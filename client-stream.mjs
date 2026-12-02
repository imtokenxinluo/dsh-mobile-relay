#!/usr/bin/env node
/**
 * 流式隧道 —— 本机侧（实验版）。
 *
 * 与旧版差别：收到上游的第一块响应就立刻 `open`，之后每块 `chunk`，
 * 结束时 `end`。因此 SSE、逐字输出、大文件都不会被憋在内存里。
 *
 * 顺序保证：先 await open 再放行数据，chunk 用 promise 链串行推送，
 * 否则 open/chunk 并发到达会让服务端把正文当成"未写头"的响应。
 *
 *   node client-stream.mjs --server http://1.2.3.4:8082 --token … --target http://127.0.0.1:4170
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

function post(path, payload) {
  const body = Buffer.from(JSON.stringify(payload))
  return new Promise((resolve) => {
    const request = http.request(`${SERVER}${path}`, {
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

async function forward(job) {
  const body = Buffer.from(String(job.body ?? ''), 'base64')
  const headers = { ...(job.headers ?? {}) }
  delete headers['accept-encoding']
  headers.host = target.host
  // 上游会校验 Origin/Referer（防 CSRF）；隧道改变了对外地址，这里改回目标自身的源。
  // Origin 必须精确等于「协议+主机+端口」，不能带路径或尾斜杠（上游做严格比对）。
  if (typeof headers.origin === 'string' && headers.origin !== '') headers.origin = target.origin
  if (typeof headers.referer === 'string' && headers.referer !== '') {
    try {
      const parsed = new URL(headers.referer)
      headers.referer = `${target.origin}${parsed.pathname}${parsed.search}`
    } catch {
      delete headers.referer
    }
  }

  if (process.env.DEBUG_HEADERS === '1') console.log('forward', job.method, job.path, 'origin=', headers.origin, 'host=', headers.host)

  await new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve()
    }

    const request = http.request({
      hostname: target.hostname,
      port: target.port === '' ? 80 : Number(target.port),
      path: job.path,
      method: job.method,
      headers,
    }, (response) => {
      // 先暂停，等 open 落地再放数据，保证服务端先拿到状态码和响应头。
      response.pause()
      const outHeaders = { ...response.headers }
      delete outHeaders['transfer-encoding']
      delete outHeaders['content-encoding']
      const status = response.statusCode ?? 502

      let chain = post('/_relay/open', { id: job.id, status, headers: outHeaders })
      response.on('data', (chunk) => {
        const data = chunk.toString('base64')
        chain = chain.then(() => post('/_relay/chunk', { id: job.id, data }))
      })
      response.on('end', () => {
        chain.then(() => post('/_relay/end', { id: job.id })).then(finish)
      })
      response.on('error', () => {
        chain.then(() => post('/_relay/end', { id: job.id })).then(finish)
      })
      response.resume()
    })

    request.on('error', async (error) => {
      await post('/_relay/open', { id: job.id, status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' } })
      await post('/_relay/chunk', { id: job.id, data: Buffer.from(`隧道转发失败：${error.message}`).toString('base64') })
      await post('/_relay/end', { id: job.id })
      finish()
    })

    if (body.length > 0) request.write(body)
    request.end()
  })
}

function pull() {
  return new Promise((resolve) => {
    const request = http.request(`${SERVER}/_relay/pull`, {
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

async function worker() {
  for (;;) {
    const job = await pull()
    if (job === null) {
      await new Promise((resolve) => setTimeout(resolve, 200))
      continue
    }
    void forward(job)
  }
}

console.log(`stream relay client → ${SERVER}  (target ${TARGET}, ${PARALLEL} parallel)`)
for (let index = 0; index < PARALLEL; index += 1) void worker()
