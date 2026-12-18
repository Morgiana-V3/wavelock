/** 独立开发配置，回环服务器覆盖本机代理与内置浏览器，不变更系统代理和证书。 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const profile = await mkdtemp(join(tmpdir(), 'wavelock-payload-ui-'))
await writeFile(join(profile, 'mcp-access.json'), JSON.stringify({ mode: 'write' }))
const client = new Client({ name: 'payload-check', version: '1.0.0' })
const call = async (name, input = {}) => {
  const result = await client.callTool({ name: 'wavelock_' + name, arguments: input })
  assert.equal(result.structuredContent?.success, true, result.structuredContent?.message)
  return result.structuredContent.data
}
const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64')
const logo = await readFile('src/assets/image/logo--wave.png')
const sample =
  '{"code":200,"data":{"id":9007199254740993123,"name":"WAVELOCK","tags":["本机","调试"],"active":true,"token":"private-value"}}'
const large = JSON.stringify({ first: '首段', value: 'A'.repeat(17 * 1024 * 1024), last: '末段' })
const script =
  'export default "/src/assets/icon.webp"\n//# sourceMappingURL=data:application/json;base64,' +
  'e30='.repeat(40)
const origin = createServer((req, res) => {
  const send = (type, value, headers = {}) =>
    res.writeHead(200, { 'content-type': type, ...headers }).end(value)
  req.resume()
  switch (req.url) {
    case '/':
      return send(
        'text/html',
        '<!doctype html><meta charset="UTF-8"><title>测试页面</title><img src="/inside.webp">'
      )
    case '/inside.webp':
    case '/icon.webp':
      return send('image/webp', webp)
    case '/icon.webp?import':
      return send('text/javascript', script)
    case '/logo.png':
      return send('image/png', logo)
    case '/large':
      return send('application/json', large)
    case '/empty':
      return res.writeHead(204).end()
    default:
      return send('text/plain; charset=utf-8', gzipSync(sample), {
        'content-encoding': 'gzip',
        'set-cookie': 'private-cookie',
        'cache-control': 'no-cache'
      })
  }
})
origin.listen(0, '127.0.0.1')
await once(origin, 'listening')
const host = '127.0.0.1:' + origin.address().port
const url = 'http://' + host
const app = await electron.launch({
  executablePath: require('electron'),
  args: ['--user-data-dir=' + profile, '--disable-backgrounding-occluded-windows', '.'],
  timeout: 18000
})
const page = await app.firstWindow({ timeout: 12000 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.setDefaultTimeout(8500)
const button = (name) => page.getByRole('button', { name, exact: true })
const shot = (name) =>
  page.screenshot({
    path: '.artifact/desktop/payload-' + name + '.png',
    scale: 'css',
    animations: 'disabled'
  })
const run = async (input) => {
  const result = await page.evaluate((input) => window.wavelock.run(input), input)
  assert.equal(result.success, true, JSON.stringify(result))
}
const send = (port, path, data) =>
  new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        path: url + path,
        method: data ? 'POST' : 'GET',
        headers: {
          host,
          ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {})
        },
        agent: false
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => resolve(Buffer.concat(chunks)))
        res.on('error', reject)
      }
    )
    req.on('error', reject)
    req.setTimeout(12000, () => req.destroy(new Error('本机代理超时')))
    req.end(data)
  })
const pick = async (text) => page.locator('.request-item').filter({ hasText: text }).first().click()
const body = page.locator('.view--body-viewer')
const code = body.locator('code').first()
const image = body.getByAltText('图片预览')
try {
  await button('网络请求').click()
  await run({ kind: 'configure', port: 8899, isRecordingAll: true })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(process.cwd(), 'out/main/mcp.js'), join(profile, 'mcp-session.json')]
    })
  )
  assert.deepEqual((await call('status')).agent, { mode: 'write', remember: true })
  await call('proxy_start', { automatic: true })
  const port = await page.evaluate(async () => (await window.wavelock.snapshot()).data.proxy.port)
  assert.deepEqual(await send(port, '/icon.webp'), webp)
  assert.equal((await send(port, '/icon.webp?import')).toString(), script)
  await send(port, '/logo.png')
  await send(port, '/empty')
  await send(port, '/api/info?page=1&lang=zh-CN', '{"keys":[1,2],"password":"private-password"}')
  const result = await call('requests', { search: '/api/info' })
  const requestId = result.items[0].id
  const position = await call('navigate', {
    panel: 'network',
    requestId,
    detailTab: 'response',
    expanded: true
  })
  assert.equal(position.view.detailTab, 'response')
  assert.equal(position.view.expanded, true)
  await button('收起详情').click()
  const first = await call('request_detail', { id: requestId, body: 'response', maxChars: 40 })
  const rest = await call('request_detail', {
    id: requestId,
    body: 'response',
    offset: first.responseBody.nextOffset
  })
  assert.equal(first.responseBody.text + rest.responseBody.text, sample.replace('private-value', '[已隐藏]'))
  console.log('MCP 自动接入、详情定位和脱敏续读通过')
  await body.getByText('格式化', { exact: true }).waitFor()
  const pretty = await code.textContent()
  assert.match(pretty, /\n  "code": 200/)
  assert.match(pretty, /9007199254740993123/)
  assert.doesNotMatch(pretty, /private-value/)
  await page.locator('.request-item.is-active .resource').filter({ hasText: '接口' }).waitFor()
  await shot('json')
  await button('原文').click()
  assert.equal(await code.textContent(), sample.replace('private-value', '[已隐藏]'))
  await button('请求').click()
  assert.match(await code.textContent(), /"keys": \[/)
  assert.doesNotMatch(await code.textContent(), /private-password/)
  await button('响应').click()
  await page
    .locator('.request-item')
    .filter({ hasText: '/icon.webp' })
    .filter({ hasNotText: '?import' })
    .click()
  await body.getByText('1 × 1 px').waitFor()
  assert.ok((await image.getAttribute('src')).startsWith('data:image/webp;base64,'))
  await pick('/logo.png')
  await body.getByText(/× .*px/).waitFor()
  await shot('image')
  await button('原始尺寸').click()
  await button('展开详情').click()
  await button('收起详情').click()
  await pick('?import')
  await body.locator('.source-map').waitFor()
  assert.equal(await code.textContent(), script.split('\n')[0])
  await shot('module')
  await body.locator('.source-map summary').click()
  await body.locator('.source-map code').waitFor()
  await pick('/empty')
  await body.getByText('此请求没有响应体').waitFor()
  console.log('图片、脚本、压缩 JSON、精度、脱敏、请求切换、空响应通过')
  assert.equal((await send(port, '/large')).toString(), large)
  await pick('/large')
  await button('格式化').waitFor({ timeout: 18000 })
  assert.match(await code.textContent(), /"first": "首段"/)
  const jump = body.getByRole('spinbutton')
  await jump.fill(await jump.getAttribute('max'))
  await jump.press('Enter')
  await code.filter({ hasText: '末段' }).waitFor()
  await button('原文').click()
  assert.match(await code.textContent(), /^\{"first":"首段"/)
  console.log('17 MiB 正文首尾、分段跳转、原文通过')
  await run({ kind: 'start', url: url + '/' })
  await pick('/inside.webp')
  await body.getByText('1 × 1 px').waitFor()
  console.log('内置浏览器 WebP 预览通过')
  await run({ kind: 'clear' })
  await page.locator('.request-list').waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
  console.log('请求详情开发版验收通过')
} catch (error) {
  console.log('界面错误', errors)
  await shot('error').catch(() => {})
  throw error
} finally {
  await client.close()
  await app.close()
  origin.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
}
