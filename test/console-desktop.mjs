/** 网页日志检查：真实浏览器内核打开带 CSP 的远程网页，核对日志、对象内容和读取开关。 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const [entry = '.'] = process.argv.slice(2)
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
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const read = () =>
    page.evaluate(async () => (await window.wavelock.debug({ kind: 'console' })).data.console.entries)
  await page.getByRole('textbox', { name: '规则文本' }).waitFor()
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
  const waitCount = async (test, count) => {
    for (let i = 0; i < 50; i++) {
      if ((await read()).filter(test).length === count) return
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal((await read()).filter(test).length, count)
  }

  for (const path of ['/header', '/meta']) {
    const { seen, title, scripts } = await open('http://h5.test' + path + '?token=private')
    // 网页自己的脚本照常运行，安全策略没有报错，也没有留下多余标签。
    assert.equal(title, '脚本已运行')
    assert.equal(scripts, 1)
    assert.deepEqual(
      seen.filter((text) => /Content Security Policy|violat/i.test(text)),
      []
    )
    await waitCount((item) => item.text.includes('批量 19'), path === '/header' ? 1 : 2)
  }
  const entries = await read()
  const find = (text) => entries.find((item) => item.text.includes(text))
  const text = JSON.stringify(entries)
  assert.ok(!text.includes('private') && !text.includes('secret') && !text.includes('token'), text)
  assert.match(find('普通日志').text, /普通日志 42/)
  assert.match(find('普通日志').source, /app\.js:3:9/)
  assert.match(find('异步出错').text, /未处理的 Promise 错误 TypeError: 异步出错/)
  assert.match(find('资源加载失败').text, /<img> http:\/\/h5\.test\/missing\.png/)
  assert.ok(find('标题'))
  assert.match(text, /小明/)
  assert.match(text, /循环引用/)

  // 点击后的报错实时出现。
  await app.evaluate(() =>
    globalThis.view.webContents.executeJavaScript('void document.querySelector("#fail").click()')
  )
  await waitCount((item) => item.text.includes('点击出错'), 1)
  const total = (await read()).length

  // 只匹配到全局规则的网页，以及关闭开关后的网页都不改动。
  await open('http://other.test/header')
  await page.getByRole('button', { name: '代理设置' }).first().click()
  const watching = page.getByRole('switch', { name: '读取网页日志' })
  await watching.click()
  await page.waitForFunction(async () => !(await window.wavelock.snapshot()).data.proxy.isWatchingPages)
  assert.equal(await watching.getAttribute('aria-checked'), 'false')
  await open('http://h5.test/header')
  assert.equal((await read()).length, total)

  // 调试浏览器用自己的开发者工具，不重复抓取。
  await watching.click()
  await page.waitForFunction(async () => (await window.wavelock.snapshot()).data.proxy.isWatchingPages)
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
  assert.equal((await read()).length, total)
  assert.deepEqual(errors, [])
  console.log('网页日志通过：CSP 网页、对象内容、读取开关和调试浏览器排除。')
} finally {
  await app.close().catch(() => undefined)
  origin.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
