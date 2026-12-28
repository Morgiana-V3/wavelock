/**
 * 操作录制的真实流程：在内置调试浏览器和手机网页上操作，再由 stdio 客户端读取时间线。
 * 手机用假的 adb 接到电脑上的 Chrome，不碰真实手机。需要本机安装 Chrome。
 * 用法：node test/trace-desktop.mjs [主进程入口] [browser|phone] [截图目录]
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { chromium, _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const [entry = '.', only, shots] = process.argv.slice(2)
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, message) => {
  for (let i = 0; i < 80; i++) {
    const value = await check()
    if (value) return value
    await delay(100)
  }
  assert.fail(message)
}

const html = `<!doctype html><meta charset="utf-8"><title>下单页</title>
<style>body{margin:20px}label,button,select,input{display:block;margin:8px 0}</style>
<label for="user">账号</label><input id="user">
<input id="pass" type="password" placeholder="密码">
<select id="city"><option value="1">北京</option><option value="2">上海</option></select>
<label><input id="agree" type="checkbox">同意协议</label>
<button id="buy" onclick="buy()">提交订单</button>
<button id="next" onclick="history.pushState({}, '', '/done')">完成</button>
<iframe src="/frame" width="300" height="80"></iframe>
<div class="toolbar"><b>促销提醒</b><span class="close-btn_a1b2c"><svg width="20" height="20"></svg></span></div>
<textarea id="search" placeholder="今日热词"></textarea>
<img src="BEACON" alt="">
<div style="height:3000px"></div>
<script>
const buy = async () => {
  const r = await fetch('/api/order', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: user.value, password: pass.value }) })
  console.error('下单失败', (await r.json()).message)
}
</script>`
const origin = createServer((request, response) => {
  if (request.url === '/api/order') {
    request.resume()
    response.writeHead(500, { 'content-type': 'application/json', 'set-cookie': 'sid=private' })
    return response.end('{"message":"库存不足"}')
  }
  // 和统计打点一样，用图片请求但不返回图片，浏览器会拦下。
  if (request.url.startsWith('/log')) {
    response.writeHead(200, { 'content-type': 'application/json', 'x-content-type-options': 'nosniff' })
    return response.end('{}')
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(
    request.url === '/frame'
      ? '<meta charset="utf-8"><button id="inner">框架按钮</button>'
      : html.replace('BEACON', beacon)
  )
})
await new Promise((resolve) => origin.listen(0, '127.0.0.1', resolve))
const site = 'http://127.0.0.1:' + origin.address().port
const beacon = 'http://localhost:' + origin.address().port + '/log?a=1'

const run = async (kind) => {
  const root = await mkdtemp(join(tmpdir(), 'wavelock-trace-desktop-'))
  const env = { ...process.env }
  let chrome
  let remote
  if (kind === 'phone') {
    execFileSync(
      join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
      [
        '/nologo',
        '/codepage:65001',
        '/out:' + join(root, 'adb.exe'),
        join(import.meta.dirname, 'fixtures/Adb.cs')
      ],
      { windowsHide: true }
    )
    await writeFile(join(root, 'devices.txt'), 'TEST1\tdevice\n')
    await writeFile(join(root, 'log.txt'), '')
    // 软件跟随手机前台的 App 接入网页。
    await writeFile(
      join(root, 'front.txt'),
      'topResumedActivity=ActivityRecord{1 u0 com.android.chrome/com.google.android.apps.chrome.Main t1}\n0: 1 @chrome_devtools_remote\n'
    )
    env.PATH = root + ';' + process.env.PATH
    chrome = spawn(
      join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
      [
        '--headless=new',
        '--remote-debugging-port=0',
        '--no-first-run',
        '--user-data-dir=' + join(root, 'chrome'),
        site
      ],
      { stdio: 'ignore' }
    )
    const port = await until(
      () =>
        readFile(join(root, 'chrome/DevToolsActivePort'), 'utf8')
          .then((text) => text.split('\n')[0])
          .catch(() => ''),
      'Chrome 没有启动'
    )
    await writeFile(join(root, 'devtools.txt'), port)
    remote = await chromium.connectOverCDP('http://127.0.0.1:' + port)
  }
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['--user-data-dir=' + join(root, 'profile'), '--disable-backgrounding-occluded-windows', entry],
    env,
    timeout: 18000
  })
  const client = new Client({ name: 'wavelock-trace-check', version: '1.0.0' })
  try {
    const page = await app.firstWindow({ timeout: 12000 })
    page.setDefaultTimeout(8000)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.getByRole('textbox', { name: '规则文本' }).waitFor()
    const info = await page.evaluate(async () => (await window.wavelock.mcp({ kind: 'state' })).data)
    await client.connect(new StdioClientTransport(info.config))
    assert.ok((await page.evaluate(() => window.wavelock.mcp({ kind: 'mode', mode: 'write' }))).success)
    const call = async (name, input = {}, isOk = true) => {
      const response = await client.callTool({ name: 'wavelock_' + name, arguments: input })
      const result = response.structuredContent
      assert.equal(result.success, isOk, name + ' ' + JSON.stringify(result).slice(0, 400))
      return isOk ? { ...result.data, response } : result
    }
    const snapshot = () => page.evaluate(async () => (await window.wavelock.snapshot()).data)
    const shot = async (name) => shots && page.screenshot({ path: join(shots, kind + '-' + name + '.png') })
    assert.equal((await call('trace_read', {}, false)).code, 'TRACE_MISSING')

    // 两边提供同样的操作，浏览器走 Agent 工具发出的真实输入，手机走 Chrome 自己的输入。
    let act
    const command = (value) =>
      page.evaluate(async (input) => {
        const reply = await window.wavelock.run(input)
        if (!reply.success) throw new Error(reply.message)
      }, value)
    if (kind === 'browser') {
      await command({ kind: 'startProxy', isAutomatic: true })
      await call('browser_launch', { url: site })
      await page.getByRole('button', { name: '调试浏览器', exact: true }).click()
      const press = (text) =>
        app.evaluate(async ({ webContents }, value) => {
          const view = webContents.getAllWebContents().find((item) => item.getTitle() === '下单页')
          for (const type of ['keyDown', 'char', 'keyUp']) view.sendInputEvent({ type, keyCode: value })
        }, text)
      act = {
        fill: (selector, value) => call('page_fill', { selector, value }),
        click: (selector) => call('page_click', { selector }),
        key: press,
        wheel: () =>
          app.evaluate(({ webContents }) => {
            const view = webContents.getAllWebContents().find((item) => item.getTitle() === '下单页')
            view.sendInputEvent({ type: 'mouseWheel', x: 200, y: 200, deltaX: 0, deltaY: -400 })
          }),
        inner: () => call('page_click', { text: '框架按钮' }),
        goto: (url) => call('page_navigate', { url })
      }
    } else {
      const tab = remote.contexts()[0].pages()[0]
      await page.getByRole('button', { name: '手机调试' }).click()
      const start = page.getByRole('button', { name: '开始录制' })
      await until(async () => await start.isEnabled(), '网页接入后应能开始录制')
      act = {
        fill: (selector, value) => tab.fill(selector, value),
        click: (selector) => tab.click(selector),
        key: (key) => tab.keyboard.press(key),
        wheel: async () => {
          await tab.mouse.move(200, 200)
          await tab.mouse.wheel(0, 400)
        },
        inner: () => tab.frameLocator('iframe').locator('#inner').click(),
        goto: (url) => tab.goto(url)
      }
      assert.equal((await call('trace_start', { source: 'phone' }, false)).code, 'PHONE_NOT_CONNECTED')
    }

    // 默认不截图，手机这一轮打开开关。
    if (kind === 'phone') {
      await page.getByRole('button', { name: '录制列表' }).click()
      const option = page.getByRole('switch', { name: '录制时截图' })
      assert.equal(await option.getAttribute('aria-checked'), 'false')
      await option.click()
      assert.equal(await option.getAttribute('aria-checked'), 'true')
      await page.getByRole('button', { name: '关闭弹窗' }).click()
    }
    await page.getByRole('button', { name: '开始录制' }).click()
    const stop = page.getByRole('button', { name: '停止录制' })
    await stop.waitFor()
    await delay(300)
    await act.fill('#user', '小明')
    await act.fill('#pass', 'hunter2-secret')
    await act.click('#agree')
    await act.click('#buy')
    await delay(900)
    await shot('recording')
    await act.click('#user')
    await act.key('Escape')
    await act.inner()
    await act.click('.toolbar span')
    await act.fill('#search', '你好')
    await delay(100)
    await act.wheel()
    await delay(700)
    await act.click('#next')
    await delay(700)
    await act.goto(site + '/again')
    await delay(300)
    await act.click('#agree')
    await until(async () => (await snapshot()).trace.active.counts.steps >= 11, '操作没有全部记录')
    const live = await call('trace_read')
    assert.equal(live.isActive, true)
    await stop.click()
    const dialog = page.getByRole('dialog', { name: '操作录制' })
    await dialog.waitFor()

    const trace = await call('trace_read')
    if (process.env.DEBUG_TRACE) console.log(JSON.stringify(trace.items, null, 1))
    const text = JSON.stringify(trace.items)
    assert.equal(trace.isActive, false)
    assert.doesNotMatch(text, /hunter2/)
    const steps = trace.items.filter((item) => !['request', 'console', 'navigate'].includes(item.type))
    assert.deepEqual(
      steps.map((item) => [item.type, item.target?.selector, item.value ?? item.checked ?? item.key]),
      [
        ['input', '#user', '小明'],
        ['input', '#pass', undefined],
        ['click', '#agree', true],
        ['click', '#buy', undefined],
        ['click', '#user', undefined],
        ['key', '#user', 'Escape'],
        ['click', '#inner', undefined],
        ['click', 'span', undefined],
        ['input', '#search', '你好'],
        ['scroll', undefined, undefined],
        ['click', '#next', undefined],
        ['click', '#agree', true]
      ]
    )
    assert.deepEqual(steps[0].target, { role: 'textbox', name: '账号', selector: '#user' })
    assert.equal(steps[1].masked, true)
    assert.equal(steps[1].value, null)
    assert.equal(steps[3].target.name, '提交订单')
    assert.match(steps[6].frame, /\/frame$/)
    const { selector: _selector, ...icon } = steps[7].target
    assert.deepEqual(icon, { role: 'span', hint: 'close-btn toolbar', near: '促销提醒' })
    assert.equal(steps[8].target.name, undefined)
    assert.equal(steps[8].target.placeholder, '今日热词')
    assert.ok(steps[9].y > 100)
    assert.deepEqual(
      trace.items.filter((item) => item.type === 'navigate').map((item) => item.url),
      [site + '/', site + '/done', site + '/again']
    )
    const order = trace.items.find((item) => item.url?.endsWith('/api/order'))
    assert.equal(order.status, 500)
    assert.equal(order.after, steps[3].id)
    const issue = trace.items.find((item) => item.type === 'console')
    assert.match(issue.text, /下单失败.*库存不足/)
    assert.equal(issue.after, steps[3].id)

    const detail = await call('trace_detail', { event: order.id })
    assert.equal(detail.requestBody.text, '{"user":"小明","password":"（已隐藏）"}')
    assert.equal(detail.responseBody.text, '{"message":"库存不足"}')
    const withShot = trace.items.filter((item) => item.shot)
    if (kind === 'phone') {
      assert.ok(withShot.length >= 3, '截图数量 ' + withShot.length)
      const image = await call('trace_detail', { event: withShot[0].id, inline: true })
      assert.equal(image.response.content[0].type, 'image')
      const jpeg = await readFile(image.shotPath)
      assert.equal(jpeg.readUInt16BE(0), 0xffd8)
    } else assert.equal(withShot.length, 0)
    const blocked = await call('trace_read', { search: '/log?a=1', includeStatic: true })
    assert.match(blocked.items[0]?.error ?? '', /ORB/)
    assert.equal((await call('trace_read', { errorsOnly: true })).total, 2)

    // 界面上的列表、详情、改名、导出和删除
    await dialog.getByRole('button', { name: /^报错/ }).click()
    await dialog.getByText('/api/order').click()
    await dialog.getByText('库存不足').last().waitFor()
    await shot('dialog')
    await dialog.getByRole('textbox', { name: '录制名称' }).fill('下单失败')
    await dialog.getByRole('textbox', { name: '录制名称' }).press('Enter')
    await until(async () => (await snapshot()).trace.items[0].name === '下单失败', '改名没有保存')
    await dialog.getByRole('button', { name: '导出录制' }).click()
    const form = page.getByRole('dialog', { name: '导出录制' })
    await form.getByRole('button', { name: '取消' }).waitFor()
    await shot('export')
    await form.getByRole('button', { name: '取消' }).click()
    await dialog.getByRole('button', { name: '删除录制' }).click()
    await page.getByRole('dialog', { name: '删除录制？' }).getByRole('button', { name: '确认删除' }).click()
    await dialog.getByText('还没有录制').waitFor()
    assert.deepEqual(await readdir(join(root, 'profile/recordings')), [])
    await dialog.getByRole('button', { name: '关闭弹窗' }).click()

    // Agent 自己开始和停止；关闭窗口时会保存没停止的录制
    if (kind === 'browser') {
      const started = await call('trace_start', { source: 'browser', name: 'Agent 复现', shots: true })
      assert.equal(started.name, 'Agent 复现')
      await act.click('#buy')
      await delay(500)
      const stopped = await call('trace_stop')
      assert.deepEqual(stopped.counts, { steps: 1, requests: 1, errors: 2 })
      assert.ok((await call('trace_read')).items.some((item) => item.shot))

      // 换成本机的 Chrome 也能录，录制中新开的标签页会自动加入
      await call('browser_close')
      await call('browser_launch', { url: site, channel: 'chrome' })
      await call('trace_start', { source: 'browser' })
      await act.click('#agree')
      await call('page_tabs', { action: 'new', url: site + '/second' })
      await call('page_wait', { selector: '#buy' })
      await act.click('#buy')
      await delay(500)
      await call('trace_stop')
      const mixed = await call('trace_read', { types: ['click'] })
      assert.deepEqual(
        mixed.items.map((item) => [item.target.selector, item.page]),
        [
          ['#agree', undefined],
          ['#buy', 'p2']
        ]
      )
      assert.equal(mixed.pages[1].url, site + '/second')

      await call('trace_start', { source: 'browser', name: '退出前' })
      await act.click('#next')
      await app
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
        .catch(() => undefined)
      const saved = await until(async () => {
        const folder = join(root, 'profile/recordings')
        const list = await Promise.all(
          (await readdir(folder)).map(async (id) =>
            JSON.parse(await readFile(join(folder, id, 'info.json'), 'utf8').catch(() => '{}'))
          )
        )
        if (process.env.DEBUG_TRACE) console.log(JSON.stringify(list))
        return list.find((item) => item.name === '退出前' && item.counts.steps === 1)
      }, '关闭窗口时没有保存录制')
      assert.ok(saved.durationMs > 0)
    }
    assert.deepEqual(errors, [])
    console.log((kind === 'phone' ? '手机网页' : '调试浏览器') + '录制验证通过。')
  } finally {
    await client.close().catch(() => undefined)
    await app.close().catch(() => undefined)
    await remote?.close().catch(() => undefined)
    chrome?.kill()
    await delay(300)
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

try {
  for (const kind of only ? [only] : ['browser', 'phone']) await run(kind)
} finally {
  origin.close()
}
