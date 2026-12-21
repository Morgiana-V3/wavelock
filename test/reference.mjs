/** 可选的离线比对。只接收测试样例，使用项目外单独安装的参考版本。 */
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
const base = resolve(process.env.WAVELOCK_WHISTLE_REF)
const reference = createRequire(join(base, 'reference.cjs'))
if (reference('whistle/package.json').version !== '2.9.85') throw new Error('参考版本应为 2.9.85')
const home = mkdtempSync(join(tmpdir(), 'wl-compare-'))
try {
  process.env.WHISTLE_PATH = home
  reference('whistle/lib/config').extend({ baseDir: home, storage: 'offline' })
  reference('whistle/lib/rules')
  const Rules = reference('whistle/lib/rules/rules')
  const examples = JSON.parse(readFileSync(0, 'utf8'))
  const result = examples.map(([text, address, , method = 'GET']) => {
    const url = address.includes('://') ? address : 'https://app.test/' + address
    const rules = new Rules()
    rules.parse(text)
    const { host, rule } = rules.resolveRules({
      url,
      curUrl: url,
      fullUrl: url,
      method,
      headers: { host: new URL(url).host }
    })
    return rule?.url ?? (host ? host.matcher + (host.port ? ':' + host.port : '') : '-')
  })
  writeFileSync(1, JSON.stringify(result))
} finally {
  rmSync(home, { force: true, recursive: true, maxRetries: 3 })
}
process.exit(0)
