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
import https from 'node:https'
import os from 'node:os'

const args = new Map()
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index]
  const value = process.argv[index + 1]
  if (key?.startsWith('--') && value !== undefined) args.set(key.slice(2), value)
}

const SERVER = String(args.get('server') ?? '').replace(/\/+$/, '')
const TOKEN = String(args.get('token') ?? '')
const EXPLICIT_TARGET = String(args.get('target') ?? '').replace(/\/+$/, '')
const PARALLEL = Number(args.get('parallel') ?? 12)

/**
 * 上游地址候选：DSH 可能绑 127.0.0.1，也可能绑某个网卡 IP（或 0.0.0.0 导致只有网卡可连）。
 * 显式给了 --target 就只用它；否则启动时探一遍，谁能回应 /m 就用谁，之后每 30 秒复查一次。
 */
function targetCandidates() {
  if (EXPLICIT_TARGET !== '') return [EXPLICIT_TARGET]
  const out = ['http://127.0.0.1:3080']
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal) out.push(`http://${item.address}:3080`)
    }
  }
  return out
}

function probeTarget(candidate, timeoutMs = 1200) {
  return new Promise((resolve) => {
    let url
    try { url = new URL(`${candidate}/m`) } catch { resolve(false); return }
    const request = http.get({ hostname: url.hostname, port: url.port || 80, path: '/m', timeout: timeoutMs }, (response) => {
      response.resume()
      resolve(response.statusCode !== undefined)
    })
    request.on('timeout', () => { request.destroy(); resolve(false) })
    request.on('error', () => resolve(false))
  })
}

let TARGET = EXPLICIT_TARGET !== '' ? EXPLICIT_TARGET : 'http://127.0.0.1:3080'
let target = new URL(TARGET)

async function resolveTarget({ quiet = false } = {}) {
  for (const candidate of targetCandidates()) {
    if (await probeTarget(candidate)) {
      if (candidate !== TARGET) {
        TARGET = candidate
        target = new URL(TARGET)
        console.log(`上游切换为 ${TARGET}`)
      }
      return true
    }
  }
  if (!quiet) console.error('上游暂时没有响应（DSH 是不是没开？）')
  return false
}

if (SERVER === '' || TOKEN === '') {
  console.error('需要 --server 与 --token')
  process.exit(1)
}

// 服务端可以是 https（全部走 443），上游 DSH 仍是本机 http
const agent = SERVER.startsWith('https:') ? https : http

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
    // DSH 0.3 的 Connection 网关要求 Origin 的 authority 与 Host 一致；浏览器在 POST 上
    // 会带 Origin: https://公网域名，而隧道把 Host 改成了本机 target（127.0.0.1:3080），
    // 两者对不上就是 403 forbidden（GET 不带 Origin，所以页面能打开、发消息却失败）。
    // 这里是已认证的本机转发：去掉这两个浏览器来源标记，让请求按本地 target 处理。
    delete headers.origin
    delete headers['sec-fetch-site']
    // 标记「这条请求是从中转隧道进来的」：dsh-mobile-core 的 localOnly 控制面守卫
    // 靠它拒绝经隧道来的 /api/relay/*（否则 DSH 绑定回环时它们看起来像本机请求）。
    headers['x-dsh-via'] = 'relay'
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
      if (error.code === 'ECONNREFUSED' || error.code === 'EHOSTUNREACH') {
        void resolveTarget({ quiet: true })
      }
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
    const request = agent.request(`${SERVER}/_tunnel/push`, {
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
    const request = agent.request(`${SERVER}/_tunnel/pull`, {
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

await resolveTarget({ quiet: true })
console.log(`dsh-relay client → ${SERVER}  (target ${TARGET}, ${PARALLEL} parallel)`)
for (let index = 0; index < PARALLEL; index += 1) {
  void worker(index)
}
