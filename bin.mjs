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
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))

function run(script, args) {
  const child = spawn(process.execPath, [path.join(here, script), ...args], { stdio: 'inherit' })
  child.on('exit', (code) => process.exit(code ?? 0))
}

function help() {
  console.log(`dsh-mobile-relay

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

async function main() {
  const [, , command, ...rest] = process.argv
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
    default:
      help()
  }
}

await main()
