/**
 * 推送前自检：扫描待提交内容里有没有凭据泄漏。
 *
 *   node scripts/check-secrets.mjs          # 检查仓库已跟踪文件
 *   node scripts/check-secrets.mjs --staged # 只检查暂存区（pre-commit 用）
 *
 * 命中打印位置并退出 1。装了 pre-commit hook 后提交会被自动拦下。
 */
import { execSync } from 'node:child_process'

const PATTERNS = [
  { name: 'DeepSeek/OpenAI 风格 key', regex: /\bsk-[A-Za-z0-9_-]{16,}/ },
  { name: 'npm token', regex: /\bnpm_[A-Za-z0-9]{30,}/ },
  { name: 'GitHub token', regex: /\bgh[pousr]_[A-Za-z0-9]{30,}/ },
  { name: '私钥', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: '命令行 token', regex: /--token\s+[A-Za-z0-9_-]{16,}/ },
  { name: '赋值式 token', regex: /\b(token|secret|api_key|apikey)\s*[:=]\s*['"][A-Za-z0-9_-]{16,}['"]/i },
  { name: '硬编码密码', regex: /(password|passwd|pwd)\s*[:=]\s*['"][^'"]{6,}['"]/i },
  // 高熵随机串（32 位以上、大小写数字混合）：中转 token 就是这种形状
  { name: '疑似高熵凭据', regex: /\b(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,}\b/ },
]

const IGNORE_PATHS = [
  /node_modules\//,
  /\.git\//,
  /\.tgz$/,
  /\.(png|jpg|jpeg|gif|webp|ico|db|woff2?)$/i,
  /pnpm-lock\.yaml$/,
  /check-secrets\.mjs$/,
]

// 允许例外：写清楚原因，别整仓库放开
const ALLOW_LINE = /secret-scan-allow/

const stagedOnly = process.argv.includes('--staged')

const files = execSync(stagedOnly ? 'git diff --cached --name-only' : 'git ls-files', { encoding: 'utf8' })
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean)

const hits = []
for (const file of files) {
  if (IGNORE_PATHS.some((pattern) => pattern.test(file))) continue
  let text
  try {
    text = execSync(`git show ${JSON.stringify(`:${file}`)}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] })
  } catch {
    continue
  }
  const lines = text.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (ALLOW_LINE.test(line)) continue
    for (const pattern of PATTERNS) {
      if (pattern.regex.test(line)) {
        hits.push({ file, line: index + 1, kind: pattern.name, preview: line.trim().slice(0, 90) })
        break
      }
    }
  }
}

if (hits.length === 0) {
  console.log(`✓ 没发现凭据（检查了 ${files.length} 个文件）`)
  process.exit(0)
}

console.error(`✗ 发现 ${hits.length} 处疑似凭据：\n`)
for (const hit of hits) {
  console.error(`  ${hit.file}:${hit.line}  [${hit.kind}]`)
  console.error(`    ${hit.preview}`)
}
console.error('\n处理：改成占位符；确实需要保留的行，在行尾加注释 `secret-scan-allow` 并写原因。')
process.exit(1)
