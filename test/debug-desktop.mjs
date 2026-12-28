/** 用临时用户目录验证网络工具。仅连接回环测试页面，禁止启动系统代理。 */
import { createRequire } from 'node:module'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { _electron as electron } from 'playwright-core'
const require = createRequire(import.meta.url)
const root = await mkdtemp(join(tmpdir(), 'wl-debug-'))
const plugin = await mkdtemp(join(root, 'plugin-'))
await writeFile(join(plugin, 'package.json'), '{"name":"whistle.fixture","main":"plugin.cjs"}')
await writeFile(
  join(plugin, 'plugin.cjs'),
  'exports.rulesServer=server=>server.on("request",(req,res)=>res.end("* reqHeaders://x-demo="+req.originalReq.ruleValue))'
)
let seen
const origin = createServer((_req, res) => {
  if (_req.url === '/page') {
    seen = _req.headers['x-demo']
    res.writeHead(200, { 'content-type': 'text/html' })
    return res.end(
      '<!doctype html><html><head></head><body><button>Debug</button><script>console.warn("page ready")</script><script src="/dev.js"></script></body></html>'
    )
  }
  if (_req.url === '/dev.js') {
    res.writeHead(200, { 'content-type': 'application/javascript' })
    return res.end('"use strict";console.info({event:"loaded",token:"private-example"})')
  }
  res.writeHead(201, { 'content-type': 'application/json', trailer: 'x-request-id' })
  res.addTrailers({ 'x-request-id': 'mock-tail-42' })
  res.end('{"ready":true}')
})
origin.listen(0, '127.0.0.1')
await once(origin, 'listening')
const app = await electron.launch({
  executablePath: require('electron'),
  args: ['--user-data-dir=' + root, '.'],
  timeout: 12000
})
try {
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(5000)
  const click = (name) => page.getByRole('button', { name, exact: true }).last().click()
  await click('规则资源')
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, plugin)
  await click('加载本地插件')
  await page.getByText('whistle.fixture', { exact: true }).waitFor()
  await click('卸载')
  await page.getByText('whistle.fixture', { exact: true }).waitFor({ state: 'detached' })
  await click('加载本地插件')
  await page.getByText('whistle.fixture', { exact: true }).waitFor()
  await page.getByLabel('资源名称').fill('demo.rules')
  const resourceType = page.locator('select:has(option[value="pac"])')
  for (const type of ['tpl', 'rawfile', 'trailers', 'pipe', 'sniCallback']) {
    await resourceType.selectOption(type)
    await page.getByText(type + '://{demo.rules}', { exact: true }).waitFor()
  }
  await resourceType.selectOption('reqRules')
  await page.getByText('reqRules://{demo.rules}', { exact: true }).waitFor()
  await resourceType.selectOption('resRules')
  await page.getByText('resRules://{demo.rules}', { exact: true }).waitFor()
  await page.getByLabel('资源名称').fill('mock.pac')
  await resourceType.selectOption('pac')
  await page.getByText('pac://{mock.pac}', { exact: true }).waitFor()
  await page.getByLabel('资源文本').fill('function FindProxyForURL(url,host){return "DIRECT"}')
  await click('保存')
  await page.waitForFunction(async () => (await window.wavelock.snapshot()).data?.ruleText?.includes('mock'))
  await click('网络抓取')
  await click('网络工具')
  await page.getByLabel('请求网址').fill('http://127.0.0.1:' + origin.address().port + '/check')
  await click('发送')
  await page.getByText('响应 · 201').waitFor()
  await click('断点')
  await page.getByLabel('断点匹配条件').fill('/api/data')
  await click('应用')
  await page.getByText(/请求前 · \/api\/data/).waitFor()
  await click('关闭')
  await click('HAR')
  await page.getByText(/HAR 1.2 · 1 条/).waitFor()
  await click('关闭弹窗')
  await page.locator('.request-item').first().click()
  await click('响应')
  await page.getByText('响应尾部字段', { exact: false }).first().waitFor()
  await page.getByText('mock-tail-42', { exact: true }).waitFor()
  await click('手机调试')
  await page.locator('.proxy-more').click()
  await page.getByRole('menuitem', { name: 'Wi-Fi 代理（iPhone）' }).click()
  await page.getByText('开始配对').waitFor()
  await click('元素检查')
  await page.getByLabel(/在规则里给本机页面加上/).waitFor()
  const port = await page.evaluate(async (backend) => {
    const api = window.wavelock
    const state = (await api.snapshot()).data
    const rules = await api.run({
      kind: 'editRules',
      profileId: state.activeId,
      revision: state.ruleRevision,
      text: 'debug.test 127.0.0.1:' + backend + ' log://demo weinre://demo whistle.fixture://desktop'
    })
    if (!rules.success) throw new Error(rules.message)
    const started = await api.run({ kind: 'startProxy', isAutomatic: true })
    if (!started.success) throw new Error(started.message)
    return (await api.snapshot()).data.proxy.port
  }, origin.address().port)
  const windowId = await app.evaluate(async ({ BrowserWindow, session }, proxyPort) => {
    const local = session.fromPartition('page-debug-test')
    await local.setProxy({ proxyRules: '127.0.0.1:' + proxyPort })
    const browser = new BrowserWindow({ show: false, webPreferences: { session: local, sandbox: true } })
    await browser.loadURL('http://debug.test/page')
    return browser.id
  }, port)
  await page.getByRole('button', { name: /<button>/ }).click()
  const browser = app.windows().find((item) => item.url() === 'http://debug.test/page')
  await browser.waitForFunction(() => document.querySelector('div[style*="pointer-events"]'), undefined, {
    timeout: 4500
  })
  await click('取消高亮')
  await browser.waitForFunction(() => !document.querySelector('div[style*="pointer-events"]'), undefined, {
    timeout: 4500
  })
  const opened = app.waitForEvent('window', { timeout: 7500 })
  await click('打开 Weinre')
  const inspector = await opened
  assert.equal(seen, 'desktop')
  inspector.on('pageerror', (err) => console.error('weinre', err.message))
  await inspector.waitForURL(/\/client\/#/, { timeout: 6000 })
  await inspector
    .waitForFunction(() => document.body.innerText.includes('debug.test/page'), undefined, { timeout: 9000 })
    .catch(async (error) => {
      console.log((await inspector.locator('body').innerText()).slice(0, 350))
      throw error
    })
  await inspector.close()
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), windowId)
  await click('关闭弹窗')
  await page.waitForFunction(async () => {
    const reply = await window.wavelock.debug({ kind: 'console' })
    const text = JSON.stringify(reply.data.console.entries)
    return text.includes('page ready') && text.includes('private-example')
  })
  await page.evaluate(() => window.wavelock.run({ kind: 'stopProxy' }))
  const afterSwitch = await page.evaluate(async () => {
    const api = window.wavelock
    const result = await api.run({ kind: 'createProfile', name: 'second', isCopy: false })
    if (!result.success) throw new Error(result.message)
    return (await api.debug({ kind: 'state' })).data.plugins
  })
  assert.deepEqual(afterSwitch, [])
  assert.deepEqual(errors, [])
  console.log('桌面工具通过资源编辑、构造请求、断点、HAR、手机入口、日志回传和元素高亮检查。')
} finally {
  await app.close()
  origin.close()
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
