#!/usr/bin/env node
/**
 * dsh-mobile-relay —— 把家里电脑上的 DSH 手机页带到公网。
 *
 *   dsh-relay add me --port 8081          在服务器上开一个租户
 *   dsh-relay list                        列出所有租户
 *   dsh-relay server                      启动中转（服务器侧）
 *   dsh-relay client --server <url> --token <token> [--target <url>]
 *   dsh-relay rotate me                   换 token
 *   dsh-relay remove me                   删除租户
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))

function run(script, args) {
  const child = spawn(process.execPath, [path.join(here, script), ...args], { stdio: 'inherit' })
  child.on('exit', (code) => process.exit(code ?? 0))
}

function argOf(args, name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback
}

/** Self-check: what works, what is missing, and what to do next. */
async function doctor(rest) {
  const server = String(argOf(rest, '--server', process.env.DSH_RELAY_SERVER ?? '')).replace(/\/+$/, '')
  const lines = []
  const ok = (label, detail) => lines.push({ ok: true, label, detail })
  const bad = (label, detail) => lines.push({ ok: false, label, detail })

  const major = Number(process.versions.node.split('.')[0])
  if (major >= 20) ok('Node', process.versions.node)
  else bad('Node', `${process.versions.node}（需要 >= 20）`)

  const home = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
  const profiles = path.join(home, 'profiles')
  let profile = null
  try {
    for (const entry of fs.readdirSync(profiles)) {
      if (fs.existsSync(path.join(profiles, entry, 'node_modules', 'dsh-mobile-chat', 'package.json'))) {
        profile = entry
        break
      }
    }
  } catch {
    /* DSH 没装过，往下走 */
  }
  if (profile !== null) ok('插件 dsh-mobile-chat', `已安装（profile: ${profile}）`)
  else bad('插件 dsh-mobile-chat', `未安装（在 ${profiles} 下没找到）`)

  if (server === '') {
    bad('服务器', '未提供（--server http://你的地址:8081）')
  } else {
    try {
      const response = await fetch(`${server}/_relay/health`, { signal: AbortSignal.timeout(6000) })
      const body = await response.json()
      ok('服务器', `${server} 可达（tenant: ${body.tenant ?? '?'}）`)
      if (body.online === true) ok('隧道', `在线，${body.waiting ?? 0} 路等待`)
      else bad('隧道', '客户端未连接（本机 client 没在跑，或 token 不对）')
    } catch (error) {
      bad('服务器', `${server} 连不上：${error.message}`)
    }
  }

  for (const line of lines) {
    console.log(`${line.ok ? '✓' : '✗'} ${line.label}${line.detail === '' ? '' : `  ${line.detail}`}`)
  }
  if (lines.some((line) => !line.ok)) {
    console.log('\n修法：')
    console.log('  ✗ 插件    → npx @deepseek-ai/dsh plugin --profile web add dsh-mobile-chat')
    console.log('  ✗ 隧道    → dsh-relay client --server <地址> --token <token>')
    process.exitCode = 1
  }
}

function help() {  console.log(`dsh-mobile-relay

  add <id> [--port N] [--tenants <file>]   在服务器上创建租户
  list                                     列出租户
  rotate <id>                              重置租户 token
  remove <id>                              删除租户
  server [--host 0.0.0.0] [--tenants f]    启动中转服务（服务器侧）
  client --server <url> --token <t>        连接本机 DSH（电脑侧）
         [--target http://127.0.0.1:3080] [--parallel 4]
  health <server-url>                      检查某台服务器上的租户状态

示例：
  dsh-relay add me --port 8081
  dsh-relay server --host 0.0.0.0
  dsh-relay client --server http://1.2.3.4:8081 --token <token>

文档：https://www.npmjs.com/package/dsh-mobile-relay
`)
}

async function main() {  const [, , command, ...rest] = process.argv
  switch (command) {
    case 'server':
      return run('relay.mjs', rest)
    case 'client':
      return run('client.mjs', rest)
    case 'add':
    case 'list':
    case 'remove':
    case 'rotate':
      return run('admin.mjs', [command, ...rest])
    case 'health': {
      const server = rest[0]
      if (server === undefined) {
        console.error('用法：dsh-relay health <server-url>')
        process.exitCode = 1
        return
      }
      const response = await fetch(`${server.replace(/\/+$/, '')}/_relay/health`).catch(() => null)
      console.log(response === null ? '连不上' : JSON.stringify(await response.json()))
      return
    }
    case 'doctor':
      return doctor(rest)
    default:
      help()
  }
}

await main()
