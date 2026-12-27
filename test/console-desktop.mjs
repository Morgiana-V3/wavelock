/** 控制台页面检查：真实浏览器内核打开带 CSP 的远程网页，核对日志、对象展开、筛选和开关。 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const [entry = '.', shots] = process.argv.slice(2)
const root = await mkdtemp(join(tmpdir(), 'wl-console-'))
const script = `
document.title = '脚本已运行'
console.log('普通日志', 42)
console.log({ user: { name: '小明', tags: ['a', 'b'] }, count: 3 })
console.log('%c标题', 'color:red', [1, 2, 3])
console.warn('警告内容')
const self = { name: 'loop' }; self.self = self; console.info(self)
let depth = 0; for (let i = 0; i < 20; i++) console.debug('批量 ' + i)
document.querySelector('#fail').onclick = () => { throw new Error('点击出错') }
Promise.reject(new TypeError('异步出错'))
const image = new Image(); image.src = '/missing.png?token=1'; document.body.append(image)
`
const body = '<button id="fail">出错</button><p id="inline">x</p><script src="/app.js?key=secret"></script>'
const policy = "default-src 'none'; script-src 'self'; img-src 'self'"
const pages = {
  '/header': { headers: { 'content-security-policy': policy }, html: '<head><title>a</title></head>' + body },
  '/meta': {
    headers: {},
    html: `<head><meta http-equiv="Content-Security-Policy" content="${policy}"></head>` + body
  }
}
const origin = createServer((request, response) => {
  const path = request.url.split('?')[0]
  if (path === '/app.js') {
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    return response.end(script)
  }
  const page = pages[path]
  if (!page) return response.writeHead(404).end()
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...page.headers })
  response.end('<!doctype html><html>' + page.html + '</html>')
})
// 127.0.0.2 不算本机页面，用来代表远程服务器。
await new Promise((resolve) => origin.listen(0, '127.0.0.2', resolve))
const app = await electron.launch({
  executablePath: require('electron'),
  args: ['--user-data-dir=' + root, entry],
  timeout: 18000
})
try {
  const page = await app.firstWindow({ timeout: 12000 })
  page.setDefaultTimeout(6000)
  const view = page.locator('.view--page-console')
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const shot = (name) => shots && page.screenshot({ path: join(shots, 'console-' + name + '.png') })
  await page.getByRole('textbox', { name: '规则文本' }).waitFor()
  await page.keyboard.press('Control+3')
  await view.getByText('代理还没有启动').waitFor()
  const port = await page.evaluate(async (backend) => {
    const api = window.wavelock
    const { activeId, ruleRevision } = (await api.snapshot()).data
    const text = 'h5.test 127.0.0.2:' + backend + '\n* 127.0.0.2:' + backend
    const saved = await api.run({ kind: 'editRules', profileId: activeId, revision: ruleRevision, text })
    if (!saved.success) throw new Error(saved.message)
    const started = await api.run({ kind: 'startProxy', isAutomatic: true })
    if (!started.success) throw new Error(started.message)
    return (await api.snapshot()).data.proxy.port
  }, origin.address().port)
  await view.getByText('等待网页日志').waitFor()
  await shot('empty')

  /** 打开一个普通窗口代表 WebView，返回网页自己看到的控制台内容。 */
  const open = (url) =>
    app.evaluate(
      async ({ BrowserWindow, session }, { url, port }) => {
        const local = session.fromPartition('console-test')
        await local.setProxy({ proxyRules: '127.0.0.1:' + port })
        globalThis.view ??= new BrowserWindow({
          show: false,
          webPreferences: { session: local, sandbox: true, backgroundThrottling: false }
        })
        const seen = []
        globalThis.view.webContents.removeAllListeners('console-message')
        globalThis.view.webContents.on('console-message', (event) => seen.push(event.message))
        await globalThis.view.loadURL(url)
        await new Promise((resolve) => setTimeout(resolve, 900))
        const read = (code) => globalThis.view.webContents.executeJavaScript(code)
        return { seen, title: await read('document.title'), scripts: await read('document.scripts.length') }
      },
      { url, port }
    )
  const list = page.getByLabel('网页日志')
  const row = (text) => list.locator('.log-row').filter({ hasText: text })

  for (const path of ['/header', '/meta']) {
    const { seen, title, scripts } = await open('http://h5.test' + path + '?token=private')
    // 网页自己的脚本照常运行，安全策略没有报错，也没有留下多余标签。
    assert.equal(title, '脚本已运行')
    assert.equal(scripts, 1)
    assert.deepEqual(
      seen.filter((text) => /Content Security Policy|violat/i.test(text)),
      []
    )
    await list.getByText('打开 http://h5.test' + path, { exact: true }).waitFor()
    await row('批量 19').last().waitFor()
    await page.waitForFunction(
      (count) => document.querySelectorAll('.view--page-console .log-row').length === count,
      path === '/header' ? 27 : 54
    )
  }
  const text = await list.innerText()
  assert.ok(!text.includes('private') && !text.includes('secret') && !text.includes('token'), text)
  assert.match(await row('普通日志').first().innerText(), /普通日志 42[\s\S]*app\.js:3:9/)
  assert.match(await row('异步出错').first().innerText(), /未处理的 Promise 错误 TypeError: 异步出错/)
  assert.match(await row('资源加载失败').first().innerText(), /<img> http:\/\/h5\.test\/missing\.png/)
  assert.match(await row('标题').first().innerText(), /标题\s+\(3\) \[1, 2, 3\]/)

  const object = row('count: 3').first()
  await object.getByRole('button').first().click()
  await object.getByRole('button', { name: '展开 user' }).click()
  await object.getByText('"小明"', { exact: true }).waitFor()
  await object.getByRole('button', { name: '展开 tags' }).click()
  await object.getByText('"b"', { exact: true }).waitFor()
  const loop = row('loop').first()
  await loop.getByRole('button').first().click()
  await loop.getByText('[循环引用]', { exact: true }).last().waitFor()
  await object.scrollIntoViewIfNeeded()
  await shot('logs')

  // 点击后的报错实时出现，筛选只留下对应内容。
  await app.evaluate(() =>
    globalThis.view.webContents.executeJavaScript('void document.querySelector("#fail").click()')
  )
  await row('点击出错').waitFor()
  await page.getByRole('button', { name: /^错误/ }).click()
  assert.equal(await list.locator('.log-row:not(.is-error)').count(), 0)
  assert.equal(await list.locator('.log-row').count(), 5)
  await shot('errors')
  await page.getByRole('button', { name: '全部', exact: true }).click()
  await page.getByLabel('搜索日志').fill('批量 7')
  await page.waitForFunction(() => document.querySelectorAll('.view--page-console .log-row').length === 2)
  await page.getByLabel('搜索日志').fill('')
  await page.getByLabel('网页', { exact: true }).selectOption('h5.test/meta')
  await page.waitForFunction(() => document.querySelectorAll('.view--page-console .open-row').length === 1)
  await page.getByRole('button', { name: '清空控制台' }).click()
  await view.getByText('等待网页日志').waitFor()

  // 只匹配到全局规则的网页，以及关闭开关后的网页都不改动。
  await open('http://other.test/header')
  const watching = page.getByRole('switch', { name: '自动抓取' })
  await watching.click()
  await view.getByText('自动抓取已关闭').waitFor()
  assert.equal(await watching.getAttribute('aria-checked'), 'false')
  await open('http://h5.test/header')
  assert.equal(
    (await page.evaluate(() => window.wavelock.debug({ kind: 'console' }))).data.console.entries.length,
    0
  )

  // 调试浏览器用自己的开发者工具，不重复抓取。
  await watching.click()
  await view.getByText('等待网页日志').waitFor()
  await page.evaluate(() =>
    window.wavelock.run({ kind: 'managed', action: 'open', engine: 'embedded', url: 'http://h5.test/header' })
  )
  const managed = await app.evaluate(async ({ webContents }) => {
    for (let i = 0; i < 60; i++) {
      const found = webContents
        .getAllWebContents()
        .find((item) => item !== globalThis.view.webContents && item.getURL().startsWith('http://h5.test'))
      if (found && (await found.executeJavaScript('document.title')) === '脚本已运行') return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  })
  assert.ok(managed)
  await page.waitForTimeout(800)
  assert.equal(
    (await page.evaluate(() => window.wavelock.debug({ kind: 'console' }))).data.console.entries.length,
    0
  )
  assert.deepEqual(errors, [])
  console.log('控制台通过：CSP 网页、对象展开、筛选、清空、自动抓取开关和调试浏览器排除。')
} finally {
  await app.close().catch(() => undefined)
  origin.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
