#!/usr/bin/env node
/**
 * 流式隧道 —— 公网侧（实验版，独立于 relay.mjs）。
 *
 * 与旧版差别：响应不再打成一包，而是 `open → chunk* → end` 三次推送，
 * 服务端边收边 write 给浏览器，因此 SSE / 大响应都能透传。
 *
 *   node relay-stream.mjs --port 8082 --token <token>
 */
import http from 'node:http'
import crypto from 'node:crypto'

const args = new Map()
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index]
  const value = process.argv[index + 1]
  if (key?.startsWith('--') && value !== undefined) args.set(key.slice(2), value)
}

const PORT = Number(args.get('port') ?? 8082)
const HOST = String(args.get('host') ?? '0.0.0.0')
const TOKEN = String(args.get('token') ?? process.env.DSH_RELAY_TOKEN ?? '')
const PULL_TIMEOUT_MS = Number(args.get('pull-timeout') ?? 25_000)
const RESPONSE_TIMEOUT_MS = Number(args.get('response-timeout') ?? 120_000)
const MAX_BODY_BYTES = 8 * 1024 * 1024
const PAIR_CODE = String(args.get('pair-code') ?? process.env.DSH_PAIR_CODE ?? '')
const COOKIE_NAME = 'dshm_gate'

if (TOKEN === '') {
  console.error('需要 --token 或 DSH_RELAY_TOKEN')
  process.exit(1)
}

const waitingPulls = []
const pending = new Map() // id -> { res, timer, opened }
const stats = { requests: 0, errors: 0 }

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload))
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': body.length })
  res.end(body)
}

function sameToken(a) {
  const left = Buffer.from(String(a))
  const right = Buffer.from(TOKEN)
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('body-too-large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

  /* ── 配对门禁：通用模式必须带配对 cookie 才放行 ───────────────── */
  function gateOk(req) {
    if (PAIR_CODE === '') return true // 没配配对码就不启用门禁
    const raw = String(req.headers.cookie ?? '')
    return raw.split(';').some((part) => part.trim() === `${COOKIE_NAME}=${PAIR_CODE}`)
  }

  function pairPage(message) {
    return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>配对访问</title>
<style>
body{font:16px/1.6 -apple-system,system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#0f1115;color:#e8eaed}
form{width:min(88vw,320px)}
h1{font-size:18px;margin:0 0 6px}
p{color:#9aa0a6;font-size:13px;margin:0 0 18px}
input{width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #2b2f36;background:#171a20;color:#e8eaed;font-size:16px}
button{margin-top:12px;width:100%;padding:12px;border-radius:10px;border:0;background:#2f7bf5;color:#fff;font-size:16px}
.err{color:#f28b82;font-size:13px;margin-top:10px}
</style></head><body>
<form method="POST" action="/__pair">
  <h1>需要配对</h1>
  <p>在电脑上运行 <code>dsh-relay … --pair-code</code> 时给出的一次性口令。</p>
  <input name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="配对码" required>
  <button type="submit">进入</button>
  ${message === '' ? '' : `<div class="err">${message}</div>`}
</form></body></html>`
  }
function isStreamRequest(path) {
  return path.includes('stream') || path.includes('events')
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const authorized = sameToken(url.searchParams.get('token') ?? req.headers['x-tunnel-token'])

  if (url.pathname === '/_relay/health') {
    return sendJson(res, 200, {
      ok: true,
      online: waitingPulls.length > 0,
      waiting: waitingPulls.length,
      inflight: pending.size,
      requests: stats.requests,
      errors: stats.errors,
    })
  }

  if (url.pathname === '/_relay/pull') {
    if (!authorized) return sendJson(res, 401, { ok: false, error: 'bad-token' })
    const entry = { resolve: null, timer: null }
    const done = () => {
      if (entry.timer !== null) clearTimeout(entry.timer)
      const at = waitingPulls.indexOf(entry)
      if (at >= 0) waitingPulls.splice(at, 1)
    }
    entry.timer = setTimeout(() => {
      done()
      res.writeHead(204)
      res.end()
    }, PULL_TIMEOUT_MS)
    entry.resolve = (payload) => {
      done()
      sendJson(res, 200, payload)
    }
    waitingPulls.push(entry)
    req.on('close', done)
    return
  }

  if (url.pathname === '/_relay/open' && req.method === 'POST') {
    if (!authorized) return sendJson(res, 401, { ok: false, error: 'bad-token' })
    let payload
    try {
      payload = JSON.parse((await readBody(req, MAX_BODY_BYTES)).toString('utf8'))
    } catch {
      return sendJson(res, 400, { ok: false, error: 'bad-json' })
    }
    const job = pending.get(payload.id)
    if (job === undefined) return sendJson(res, 404, { ok: false, error: 'unknown-request' })
    if (job.res.headersSent) return sendJson(res, 200, { ok: true, duplicate: true })
    job.opened = true
    if (job.armTimer !== undefined) { clearTimeout(job.timer); job.timer = job.armTimer() }
    const headers = { ...(payload.headers ?? {}) }
    delete headers['content-length']
    delete headers.connection
    job.res.writeHead(Number(payload.status ?? 200), headers)
    job.res.flushHeaders?.()
    return sendJson(res, 200, { ok: true })
  }

  if (url.pathname === '/_relay/chunk' && req.method === 'POST') {
    if (!authorized) return sendJson(res, 401, { ok: false, error: 'bad-token' })
    let payload
    try {
      payload = JSON.parse((await readBody(req, MAX_BODY_BYTES)).toString('utf8'))
    } catch {
      return sendJson(res, 400, { ok: false, error: 'bad-json' })
    }
    const job = pending.get(payload.id)
    if (job === undefined) return sendJson(res, 404, { ok: false, error: 'unknown-request' })
    if (job.armTimer !== undefined) { clearTimeout(job.timer); job.timer = job.armTimer() }
    job.res.write(Buffer.from(String(payload.data ?? ''), 'base64'))
    return sendJson(res, 200, { ok: true })
  }

  if (url.pathname === '/_relay/end' && req.method === 'POST') {
    if (!authorized) return sendJson(res, 401, { ok: false, error: 'bad-token' })
    let payload
    try {
      payload = JSON.parse((await readBody(req, MAX_BODY_BYTES)).toString('utf8'))
    } catch {
      return sendJson(res, 400, { ok: false, error: 'bad-json' })
    }
    const job = pending.get(payload.id)
    if (job === undefined) return sendJson(res, 404, { ok: false, error: 'unknown-request' })
    clearTimeout(job.timer)
    pending.delete(payload.id)
    job.res.end()
    return sendJson(res, 200, { ok: true })
  }

  // 普通请求：交给客户端，等它 open → chunk* → end。
  // 配对路由（在任何转发之前）
  if (url.pathname === '/__pair') {
    if (req.method === 'GET' && PAIR_CODE !== '' && url.searchParams.get('k') === PAIR_CODE) {
      res.writeHead(303, { location: '/', 'set-cookie': `${COOKIE_NAME}=${PAIR_CODE}; Path=/; Max-Age=2592000; SameSite=Lax` })
      return res.end()
    }
    if (req.method === 'POST') {
      const raw = (await readBody(req, 64 * 1024)).toString('utf8')
      const code = new URLSearchParams(raw).get('code') ?? ''
      if (code === PAIR_CODE) {
        res.writeHead(303, { location: '/', 'set-cookie': `${COOKIE_NAME}=${PAIR_CODE}; Path=/; Max-Age=2592000; SameSite=Lax` })
        return res.end()
      }
      res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(pairPage('配对码不对'))
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(pairPage(''))
  }

  if (!gateOk(req)) {
    res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(pairPage(''))
  }
  stats.requests += 1
  const pull = waitingPulls.shift()
  if (pull === undefined) {
    stats.errors += 1
    return sendJson(res, 503, { ok: false, error: 'tunnel-offline' })
  }

  let body
  try {
    body = await readBody(req, MAX_BODY_BYTES)
  } catch {
    return sendJson(res, 413, { ok: false, error: 'body-too-large' })
  }

  if (process.env.DEBUG_LOG === '1' && url.pathname.includes('/assets/')) {
    console.log('REQ', url.pathname, JSON.stringify(Object.keys(req.headers).reduce((acc, k) => { if (k === 'cookie') acc[k] = String(req.headers[k]).slice(0, 20); else if (['host','origin','referer','sec-fetch-site','sec-fetch-mode','sec-fetch-dest','accept','accept-encoding','if-none-match','range','connection'].includes(k)) acc[k] = req.headers[k]; return acc }, {})))
  }

  const id = crypto.randomUUID()

  // 超时是「空闲超时」：每来一块就重置。流式响应可以长跑，但不能一直没动静。
  // 关键：头可能已经发出去了（SSE 已经在 write），这时绝不能再 writeHead，
  // 否则 ERR_HTTP_HEADERS_SENT 会把整个进程带走。
  const armTimer = () => {
    const timer = setTimeout(() => {
      const job = pending.get(id)
      pending.delete(id)
      if (job === undefined) return
      if (job.res.writableEnded) return
      if (job.res.headersSent) {
        job.res.destroy()
        return
      }
      job.res.writeHead(504, { 'content-type': 'application/json' })
      job.res.end(JSON.stringify({ ok: false, error: 'client-timeout' }))
    }, RESPONSE_TIMEOUT_MS)
    return timer
  }

  pending.set(id, { res, timer: armTimer(), opened: false, armTimer })
  res.on('close', () => {
    const job = pending.get(id)
    if (job !== undefined && job.timer !== null) clearTimeout(job.timer)
    pending.delete(id)
  })

  pull.resolve({
    id,
    stream: isStreamRequest(url.pathname),
    method: req.method,
    path: `${url.pathname}${url.search}`,
    headers: { ...req.headers },
    body: body.toString('base64'),
  })
})

process.on('uncaughtException', (error) => {
  console.error('[uncaught]', error && error.message ? error.message : String(error))
})
process.on('unhandledRejection', (reason) => {
  console.error('[unhandled]', reason && reason.message ? reason.message : String(reason))
})

server.listen(PORT, HOST, () => {
  console.log(`stream relay: http://${HOST}:${PORT}  (health: /_relay/health)`)
})
