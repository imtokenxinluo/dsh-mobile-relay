#!/usr/bin/env node
/**
 * DSH 隧道 —— 本机侧（跑在 DSH 所在电脑上）。
 *
 * 反向长轮询：向公网服务器要请求 → 转给本地 DSH → 把响应交回去。
 * 因为连接是「本机主动往外拨」，所以不需要公网 IP、不需要改路由器。
 *
 *   node client.mjs --server http://1.2.3.4:8080 --token … --target http://127.0.0.1:3080
 */
import http from 'node:http'

const args = new Map()
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index]
  const value = process.argv[index + 1]
  if (key?.startsWith('--') && value !== undefined) args.set(key.slice(2), value)
}

const SERVER = String(args.get('server') ?? '').replace(/\/+$/, '')
const TOKEN = String(args.get('token') ?? '')
const TARGET = String(args.get('target') ?? 'http://127.0.0.1:3080').replace(/\/+$/, '')
const PARALLEL = Number(args.get('parallel') ?? 12)

if (SERVER === '' || TOKEN === '') {
  console.error('需要 --server 与 --token')
  process.exit(1)
}

const target = new URL(TARGET)

function isStreamPath(path) {
  return path.includes('/session/stream')
}

function forward(job) {
  if (isStreamPath(job.path)) {
    // 长轮询隧道承载不了无限 SSE；直接 501，让页面回落到 2.5s 轮询。
    return Promise.resolve({
      id: job.id,
      status: 501,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ ok: false, error: 'stream-not-supported-by-tunnel' })).toString('base64'),
    })
  }
  return new Promise((resolve) => {
    const body = Buffer.from(String(job.body ?? ''), 'base64')
    const headers = { ...(job.headers ?? {}) }
    delete headers['accept-encoding']
    headers.host = target.host
    const request = http.request({
      hostname: target.hostname,
      port: target.port === '' ? 80 : Number(target.port),
      path: job.path,
      method: job.method,
      headers,
      timeout: 120_000,
    }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => {
        const headersOut = { ...response.headers }
        delete headersOut['content-encoding']
        resolve({
          id: job.id,
          status: response.statusCode ?? 502,
          headers: headersOut,
          body: Buffer.concat(chunks).toString('base64'),
        })
      })
    })
    request.on('timeout', () => { request.destroy(new Error('target-timeout')) })
    request.on('error', (error) => {
      resolve({
        id: job.id,
        status: 502,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
        body: Buffer.from(`隧道转发失败：${error.message}`).toString('base64'),
      })
    })
    if (body.length > 0) request.write(body)
    request.end()
  })
}

async function push(payload) {
  const body = Buffer.from(JSON.stringify(payload))
  await new Promise((resolve) => {
    const request = http.request(`${SERVER}/_tunnel/push`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': body.length, 'x-tunnel-token': TOKEN },
    }, (response) => {
      response.resume()
      response.on('end', resolve)
    })
    request.on('error', () => resolve())
    request.write(body)
    request.end()
  })
}

function pull() {
  return new Promise((resolve) => {
    const request = http.request(`${SERVER}/_tunnel/pull`, {
      method: 'GET',
      headers: { 'x-tunnel-token': TOKEN },
      timeout: 40_000,
    }, (response) => {
      if (response.statusCode === 204) {
        response.resume()
        return resolve(null)
      }
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => {
        if (response.statusCode !== 200) return resolve(null)
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch {
          resolve(null)
        }
      })
    })
    request.on('timeout', () => request.destroy(new Error('pull-timeout')))
    request.on('error', () => resolve(null))
    request.end()
  })
}

async function worker(index) {
  for (;;) {
    const job = await pull()
    if (job === null) {
      await new Promise((resolve) => setTimeout(resolve, 300))
      continue
    }
    const payload = await forward(job)
    await push(payload)
    if (index === 0) process.stdout.write('.')
  }
}

console.log(`dsh-relay client → ${SERVER}  (target ${TARGET}, ${PARALLEL} parallel)`)
for (let index = 0; index < PARALLEL; index += 1) {
  void worker(index)
}
