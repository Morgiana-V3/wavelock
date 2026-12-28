/**
 * 手机开发者工具真机联调：读取日志和元素树、在画面上标出元素、点击后选中。
 * 需要一台已授权 USB 调试、已解锁且装有 Chrome 的 Android 手机。只操作新开的本机测试页并在结束时关闭。
 * 用法：node test/phone-console-desktop.mjs [主进程入口] [手机调试页截图路径]，默认使用 out/ 的构建结果。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const adb = (...args) =>
  execFileSync('adb', args, { encoding: 'utf8', timeout: 8000, windowsHide: true }).trim()
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>开发者工具验收</title><style>body{margin:0}#card{height:200px;padding:10px;margin:20px}</style>
<div id="card" class="box">卡片</div><script>console.log('启动日志')</script>`
let opened = 0
const origin = createServer((_request, response) => {
  opened++
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(html)
})
await new Promise((resolve) => origin.listen(0, '127.0.0.1', resolve))
const port = origin.address().port
const url = 'http://localhost:' + port + '/'
const serial = adb('devices').match(/^(\S+)\tdevice$/m)?.[1]
assert.ok(serial, '没有可用的 USB 手机')
const phone = (...args) => adb('-s', serial, ...args)
const until = async (check, message) => {
  for (let i = 0; i < 60; i++) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.fail(message)
}

const profile = await mkdtemp(join(tmpdir(), 'wavelock-console-test-'))
phone('reverse', 'tcp:' + port, 'tcp:' + port)
const app = await electron.launch({
  executablePath: require('electron'),
  args: ['--user-data-dir=' + profile, process.argv[2] ?? '.'],
  timeout: 18000
})
try {
  const page = await app.firstWindow({ timeout: 12000 })
  page.setDefaultTimeout(6000)
  const activity = 'com.android.chrome/com.google.android.apps.chrome.Main'
  phone('shell', 'am', 'start', '-n', activity, '-a', 'android.intent.action.VIEW', '-d', "'" + url + "'")
  await until(() => opened, '手机没有打开测试页')
  const attach = () =>
    page.evaluate(
      async ([serial, url]) => {
        const { data } = await window.wavelock.debug({ kind: 'usbTargets', serial })
        const item = data.usbTargets.find((target) => target.url === url)
        if (!item) return false
        return (
          await window.wavelock.debug({ kind: 'usbAttach', serial, socket: item.socket, targetId: item.id })
        ).success
      },
      [serial, url]
    )
  await until(attach, '没有接入测试页')
  // 直接打开手机页，此时已接入测试页，不会再自动接入其他网页。
  await page.getByRole('button', { name: '手机调试' }).click()
  /** 在开发者工具里执行代码。all 会同时查找各层组件内部的元素。 */
  const inTools = (code) =>
    app.evaluate(({ webContents }, code) => {
      const tools = webContents.getAllWebContents().find((item) => item.getURL().startsWith('devtools://'))
      return tools?.executeJavaScript(`(() => {
        const all = (root, selector) => [...root.querySelectorAll('*')].flatMap((item) => [
          ...(item.matches(selector) ? [item] : []),
          ...(item.shadowRoot ? all(item.shadowRoot, selector) : [])
        ])
        return ${code}
      })()`)
    }, code)
  await until(
    () => inTools(`all(document, 'li').some((item) => item.innerText.includes('card'))`).catch(() => false),
    '开发者工具没有显示元素'
  )
  console.log('已验证元素树。')

  await inTools(
    `all(document, 'button').find((item) => /选择|Select an element/.test((item.ariaLabel ?? '') + item.title)).click()`
  )
  await page.locator('.pick-hint').waitFor()
  const frame = await page.locator('.phone-frame:visible').boundingBox()
  await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.width / 4)
  await page.locator('.component--node-highlight').getByText('div#card.box').waitFor()
  if (process.argv[3]) await page.screenshot({ path: process.argv[3] })
  await page.mouse.down()
  await page.mouse.up()
  await page.locator('.pick-hint').waitFor({ state: 'detached' })
  await until(
    () => inTools(`all(document, 'li.selected').some((item) => item.innerText.includes('card'))`),
    '没有选中元素'
  )
  console.log('已验证标出和选中元素。')
} finally {
  await app.close()
  // 只关闭本次打开的测试页。
  const forward = phone('forward', 'tcp:0', 'localabstract:chrome_devtools_remote')
  try {
    const list = await (await fetch('http://127.0.0.1:' + forward + '/json/list')).json()
    for (const item of list)
      if (item.url === url) await fetch('http://127.0.0.1:' + forward + '/json/close/' + item.id)
  } finally {
    phone('forward', '--remove', 'tcp:' + forward)
    phone('reverse', '--remove', 'tcp:' + port)
    origin.closeAllConnections()
    origin.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
console.log('手机开发者工具真机联调通过。')
