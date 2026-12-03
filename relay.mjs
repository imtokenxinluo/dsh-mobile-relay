#!/usr/bin/env node
/**
 * DSH 中转 —— 多租户版（公网侧）。
 *
 * 每个租户 = 一个独立端口 + 一个独立 token：
 *
 *   租户 luo  →  http://<VPS>:8081/m      （手机访问这个）
 *   客户端    →  node client.mjs --server http://<VPS>:8081 --token <luo 的 token>
 *
 * 为什么按端口而不是按子域名：手机页里全是 `/m/app.js`、`/api/mobile/v1/*`
 * 这种绝对路径，挂在 `/u/luo/` 前缀下会 404；端口隔离不需要域名，也不用改页面。
 *
 * 安全边界：只放行 /m、/m/*、/api/mobile/v1/*，桌面 UI 与控制面一律 404。
 */
import http from 'node:http'
import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'

const args = new Map()
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index]
  const value = process.argv[index + 1]
  if (key?.startsWith('--') && value !== undefined) args.set(key.slice(2), value)
}

const TENANTS_FILE = String(args.get('tenants') ?? path.resolve(process.env.DSH_RELAY_HOME ?? process.cwd(), 'tenants.json'))
const HOST = String(args.get('host') ?? '0.0.0.0')
const PULL_TIMEOUT_MS = Number(args.get('pull-timeout') ?? 25_000)
const REQUEST_TIMEOUT_MS = Number(args.get('request-timeout') ?? 60_000)
const MAX_BODY_BYTES = Number(args.get('max-body') ?? 8 * 1024 * 1024)
const RATE_LIMIT_PER_SEC = Number(args.get('rate') ?? 40)

// /api/ 整体放行：各 agent 自己负责鉴权（DSH 要设备凭据，网关要访问令牌）
const ALLOWED = [/^\/m$/, /^\/m\//, /^\/api\//]

function loadTenants() {
  if (!fs.existsSync(TENANTS_FILE)) {
    console.error(`找不到 ${TENANTS_FILE}，先运行：node admin.mjs add <id>`)
    process.exit(1)
  }
  const parsed = JSON.parse(fs.readFileSync(TENANTS_FILE, 'utf8'))
  if (!Array.isArray(parsed.tenants) || parsed.tenants.length === 0) {
    console.error('tenants.json 里没有租户')
    process.exit(1)
  }
  return parsed.tenants
}

function allowedPath(pathname) {
  return ALLOWED.some((pattern) => pattern.test(pathname))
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

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload))
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': body.length })
  res.end(body)
}

function sameToken(a, b) {
  const left = Buffer.from(String(a))
  const right = Buffer.from(String(b))
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

/** 一个租户 = 一个端口 + 自己的一组等待队列。 */
function startTenant(tenant, index) {
  const waitingPulls = []
  const pendingResponses = new Map()
  const stats = { requests: 0, errors: 0, online: false, lastSeenAt: 0 }
  const windowStart = { at: Date.now(), count: 0 }

  function rateLimited() {
    const now = Date.now()
    if (now - windowStart.at >= 1000) {
      windowStart.at = now
      windowStart.count = 0
    }
    windowStart.count += 1
    return windowStart.count > RATE_LIMIT_PER_SEC
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    // client.mjs 用的是 /_tunnel/* 旧前缀，两种都认。
    if (url.pathname.startsWith('/_tunnel/')) url.pathname = url.pathname.replace('/_tunnel/', '/_relay/')
    stats.requests += 1
    stats.lastSeenAt = Date.now()

    if (url.pathname === '/_relay/health') {
      return sendJson(res, 200, {
        ok: true,
        tenant: tenant.id,
        online: waitingPulls.length > 0,
        waiting: waitingPulls.length,
        pending: pendingResponses.size,
        requests: stats.requests,
        errors: stats.errors,
      })
    }

    if (url.pathname === '/_relay/pull') {
      if (!sameToken(url.searchParams.get('token') ?? req.headers['x-tunnel-token'], tenant.token)) {
        return sendJson(res, 401, { ok: false, error: 'bad-token' })
      }
      const entry = { resolve: null, timer: null }
      const done = () => {
        if (entry.timer !== null) clearTimeout(entry.timer)
        const position = waitingPulls.indexOf(entry)
        if (position >= 0) waitingPulls.splice(position, 1)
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

    if (url.pathname === '/_relay/push' && req.method === 'POST') {
      if (!sameToken(url.searchParams.get('token') ?? req.headers['x-tunnel-token'], tenant.token)) {
        return sendJson(res, 401, { ok: false, error: 'bad-token' })
      }
      let payload
      try {
        payload = JSON.parse((await readBody(req, MAX_BODY_BYTES)).toString('utf8'))
      } catch {
        stats.errors += 1
        return sendJson(res, 400, { ok: false, error: 'bad-json' })
      }
      const waiter = pendingResponses.get(payload.id)
      if (waiter === undefined) return sendJson(res, 404, { ok: false, error: 'unknown-request' })
      waiter.resolve(payload)
      return sendJson(res, 200, { ok: true })
    }

    if (!allowedPath(url.pathname)) return sendJson(res, 404, { ok: false, error: 'path-not-exposed' })
    if (rateLimited()) {
      stats.errors += 1
      return sendJson(res, 429, { ok: false, error: 'rate-limited' })
    }

    const pull = waitingPulls.shift()
    if (pull === undefined) return sendJson(res, 503, { ok: false, error: 'tunnel-offline' })

    let body
    try {
      body = await readBody(req, MAX_BODY_BYTES)
    } catch {
      stats.errors += 1
      return sendJson(res, 413, { ok: false, error: 'body-too-large' })
    }

    const id = crypto.randomUUID()
    const responsePromise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingResponses.delete(id)
        resolve(null)
      }, REQUEST_TIMEOUT_MS)
      pendingResponses.set(id, {
        resolve: (payload) => {
          clearTimeout(timer)
          pendingResponses.delete(id)
          resolve(payload)
        },
      })
    })

    pull.resolve({
      id,
      method: req.method,
      path: `${url.pathname}${url.search}`,
      headers: { ...req.headers, host: req.headers.host ?? '' },
      body: body.toString('base64'),
    })

    const payload = await responsePromise
    if (payload === null) {
      stats.errors += 1
      return sendJson(res, 504, { ok: false, error: 'client-timeout' })
    }

    const headers = { ...(payload.headers ?? {}) }
    delete headers['transfer-encoding']
    delete headers['content-length']
    delete headers['connection']
    const out = Buffer.from(String(payload.body ?? ''), 'base64')
    headers['content-length'] = String(out.length)
    res.writeHead(Number(payload.status ?? 502), headers)
    res.end(out)
  })

  server.on('error', (error) => {
    console.error(`[${tenant.id}] 端口 ${tenant.port} 启动失败：${error.message}`)
  })
  server.listen(tenant.port, HOST, () => {
    console.log(`[${tenant.id}] http://${HOST}:${tenant.port}/m  (tenant #${index + 1})`)
  })
  return { tenant, stats, close: () => server.close() }
}

const tenants = loadTenants()
console.log(`dsh relay：加载 ${tenants.length} 个租户`)
for (const [index, tenant] of tenants.entries()) {
  startTenant(tenant, index)
}

process.on('SIGINT', () => {
  console.log('\nbye')
  process.exit(0)
})
