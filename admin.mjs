#!/usr/bin/env node
/**
 * 租户管理 CLI（在公网服务器上运行）。
 *
 *   node admin.mjs add <id> [--port 8081]
 *   node admin.mjs list
 *   node admin.mjs remove <id>
 *   node admin.mjs rotate <id>
 *
 * 每个租户拿到：一个端口 + 一串 token。用户在自己电脑上：
 *   node client.mjs --server http://<VPS>:<port> --token <token>
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const FILE_PATH = path.resolve(process.env.DSH_RELAY_HOME ?? process.cwd(), 'tenants.json')

function read() {
  if (!fs.existsSync(FILE_PATH)) return { tenants: [] }
  return JSON.parse(fs.readFileSync(FILE_PATH, 'utf8'))
}

function write(data) {
  fs.writeFileSync(FILE_PATH, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

function token() {
  return crypto.randomBytes(24).toString('base64url')
}

function nextPort(tenants) {
  const used = new Set(tenants.map((tenant) => tenant.port))
  let port = 8081
  while (used.has(port)) port += 1
  return port
}

const [, , command, id, ...rest] = process.argv
const data = read()

function flag(name, fallback) {
  const index = rest.indexOf(`--${name}`)
  return index >= 0 && rest[index + 1] !== undefined ? rest[index + 1] : fallback
}

switch (command) {
  case 'add': {
    if (id === undefined) {
      console.error('用法：node admin.mjs add <id> [--port 8081]')
      process.exit(1)
    }
    if (data.tenants.some((tenant) => tenant.id === id)) {
      console.error(`租户 ${id} 已存在`)
      process.exit(1)
    }
    const port = Number(flag('port', nextPort(data.tenants)))
    if (data.tenants.some((tenant) => tenant.port === port)) {
      console.error(`端口 ${port} 已被占用`)
      process.exit(1)
    }
    const created = { id, port, token: token(), createdAt: new Date().toISOString() }
    data.tenants.push(created)
    write(data)
    console.log(`已创建租户 ${id}`)
    console.log(`  手机访问: http://<VPS>:${port}/m`)
    console.log(`  客户端参数: --server http://<VPS>:${port} --token ${created.token}`)
    break
  }
  case 'list': {
    if (data.tenants.length === 0) console.log('（还没有租户）')
    for (const tenant of data.tenants) {
      console.log(`${tenant.id}\t端口 ${tenant.port}\t创建于 ${tenant.createdAt}\t token ${tenant.token.slice(0, 6)}…`)
    }
    break
  }
  case 'remove': {
    const before = data.tenants.length
    data.tenants = data.tenants.filter((tenant) => tenant.id !== id)
    write(data)
    console.log(before === data.tenants.length ? `没有租户 ${id}` : `已删除 ${id}`)
    break
  }
  case 'rotate': {
    const tenant = data.tenants.find((entry) => entry.id === id)
    if (tenant === undefined) {
      console.error(`没有租户 ${id}`)
      process.exit(1)
    }
    tenant.token = token()
    write(data)
    console.log(`已轮换 ${id} 的 token：${tenant.token}`)
    console.log('记得同步更新客户端参数并重启客户端。')
    break
  }
  default:
    console.log('命令：add <id> [--port N] | list | remove <id> | rotate <id>')
}
