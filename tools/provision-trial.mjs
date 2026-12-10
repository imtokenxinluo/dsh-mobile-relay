#!/usr/bin/env node
/**
 * 免费试用开通工具（在服务器上跑）
 *
 *   node provision-trial.mjs add trial1      # 开通
 *   node provision-trial.mjs list            # 看现有的
 *   node provision-trial.mjs remove trial1   # 回收
 *
 * 做三件事：建中转租户、加一个子域反代、打印给对方的两行命令。
 * 不碰对方电脑，也不托管对方的会话——中转只转发流量。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'

const RELAY = '/opt/dsh-relay'
const CADDY = '/etc/caddy/Caddyfile'
const DOMAIN = 'dshnode.com'
const BASE_PORT = 8090

const [command, name] = process.argv.slice(2)

function readTenants() {
  const raw = JSON.parse(readFileSync(`${RELAY}/tenants.json`, 'utf8'))
  return Array.isArray(raw) ? raw : (raw.tenants ?? [])
}

function nextPort(tenants) {
  const used = new Set(tenants.map((item) => Number(item.port)).filter(Number.isFinite))
  let port = BASE_PORT
  while (used.has(port)) port += 1
  return port
}

function caddyHas(host) {
  return existsSync(CADDY) && readFileSync(CADDY, 'utf8').includes(`${host} {`)
}

function appendCaddy(host, port) {
  const block = `
${host} {
	import accesslog
	encode zstd gzip
	reverse_proxy 127.0.0.1:${port} {
		flush_interval -1
	}
}
`
  writeFileSync(CADDY, readFileSync(CADDY, 'utf8').trimEnd() + '\n' + block)
  execFileSync('caddy', ['validate', '--config', CADDY], { encoding: 'utf8' })
  execFileSync('systemctl', ['reload', 'caddy'], { encoding: 'utf8' })
}

function removeCaddy(host) {
  const text = readFileSync(CADDY, 'utf8')
  const pattern = new RegExp(`\\n${host.replace(/\./g, '\\.')} \\{[\\s\\S]*?\\n\\}\\n`, 'm')
  if (!pattern.test(text)) return false
  writeFileSync(CADDY, text.replace(pattern, '\n'))
  execFileSync('caddy', ['validate', '--config', CADDY], { encoding: 'utf8' })
  execFileSync('systemctl', ['reload', 'caddy'], { encoding: 'utf8' })
  return true
}

if (command === 'list') {
  const tenants = readTenants()
  if (tenants.length === 0) console.log('（没有租户）')
  for (const item of tenants) {
    console.log(`${item.id}\t端口 ${item.port}\t子域 ${item.id}.dshnode.com`)
  }
  process.exit(0)
}

if (!name || !/^[a-z][a-z0-9-]{1,20}$/.test(name)) {
  console.error('用法：node provision-trial.mjs add|remove|list [名称]')
  console.error('名称只能是小写字母开头，含字母数字和短横线')
  process.exit(1)
}

const host = `${name}.${DOMAIN}`

if (command === 'remove') {
  try {
    execFileSync('node', [`${RELAY}/admin.mjs`, 'remove', name], { cwd: RELAY, encoding: 'utf8' })
  } catch (error) {
    console.error('删除租户失败：', String(error.stderr || error.message).slice(0, 200))
  }
  const removed = removeCaddy(host)
  execFileSync('systemctl', ['restart', 'dsh-relay'], { encoding: 'utf8' })
  console.log(`已回收 ${name}${removed ? '，子域配置已移除' : ''}`)
  process.exit(0)
}

if (command !== 'add') {
  console.error('未知命令：', command)
  process.exit(1)
}

const tenants = readTenants()
if (tenants.some((item) => item.id === name)) {
  console.error(`租户 ${name} 已存在，换个名字或先 remove`)
  process.exit(1)
}

const port = nextPort(tenants)
const output = execFileSync('node', [`${RELAY}/admin.mjs`, 'add', name, '--port', String(port)], {
  cwd: RELAY,
  encoding: 'utf8',
})
const token = (output.match(/--token\s+([A-Za-z0-9_-]{16,})/) ?? output.match(/token[：:]\s*([A-Za-z0-9_-]{16,})/) ?? [])[1]
if (!token) {
  console.error('没能从 admin.mjs 输出里拿到 token：')
  console.error(output)
  process.exit(1)
}

if (!caddyHas(host)) appendCaddy(host, port)
execFileSync('systemctl', ['restart', 'dsh-relay'], { encoding: 'utf8' })

const url = `https://${host}/m`
console.log(`
开通完成：${name}   端口 ${port}

发给对方（两段，别发错）：

────────────────────────────────
1) 在你自己的电脑上执行（需要先启动 DSH）：

   npx dsh-mobile-relay@0.1.2 --server https://${host} --token ${token}

   保持这个窗口开着。它只做转发，不改你的任何配置。

2) 手机打开：

   ${url}

   第一次会让你配个名字，之后这台手机就记住了。
────────────────────────────────

回收：node provision-trial.mjs remove ${name}
`)
