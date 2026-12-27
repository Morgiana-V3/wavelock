/**
 * 手机控制台真机联调：对象展开、取值函数、大数组、重新接入不重复和刷新后的提示。
 * 需要一台已授权 USB 调试、已解锁且装有 Chrome 的 Android 手机。只操作新开的本机测试页并在结束时关闭。
 * 用法：node test/phone-console-desktop.mjs [主进程入口] [控制台截图路径]，默认使用 out/ 的构建结果。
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
const html = `<!doctype html><meta charset="utf-8"><title>控制台验收</title><script>
class User{constructor(){this.name='小明';this.tags=['a','b'];this.deep={level:{end:true}}}get age(){return 18}}
console.log('用户',new User(),42)
console.log(Array.from({length:250},(_,i)=>i*2))
console.log('%c样式%c %s','color:red','','完成')
console.log(new Map([['k',{v:1}]]))
const event=new Event('boom');console.log(event);console.log('error:'+event)
console.error(new TypeError('坏了'))
</script>`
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
  const rows = page.locator('.log-row')
  const row = (text) => rows.filter({ hasText: text })
  await row('error:[object Event]').waitFor()
  assert.equal(await rows.count(), 7, '日志条数不对')
  assert.equal(await row('error:[object Event]').locator('button').count(), 0, '文字不应显示展开箭头')
  await row('样式 完成').waitFor()

  const userRow = row('用户')
  const summary = /用户 User \{name: .小明., tags: Array\(2\), deep: \{…\}\} 42/
  await until(async () => summary.test((await userRow.innerText()).replace(/\s+/g, ' ')), '对象摘要不对')
  await userRow.getByRole('button', { name: /^展开 User/ }).click()
  await userRow.getByRole('button', { name: '展开 deep' }).click()
  await userRow.getByRole('button', { name: '展开 level' }).click()
  await userRow.getByText('end: true', { exact: true }).waitFor()
  await userRow.getByRole('button', { name: '读取 age' }).click()
  await userRow.getByText('age: 18').waitFor()
  console.log('已验证逐层展开和点击后读取取值函数。')

  const listRow = rows.nth(1)
  await listRow.getByRole('button', { name: /^展开 \(250\)/ }).click()
  await listRow.getByRole('button', { name: '展开 [200 … 249]' }).click()
  await listRow.getByText('249: 498').waitFor()
  const eventRow = row('Event {isTrusted')
  await eventRow.getByRole('button', { name: /^展开 Event/ }).click()
  await eventRow.getByText("type: 'boom'", { exact: true }).waitFor()
  const mapRow = row('Map(1)')
  await mapRow.getByRole('button', { name: /^展开 Map/ }).click()
  await mapRow.getByRole('button', { name: '展开 [[Entries]]' }).waitFor()
  assert.match(await row('TypeError: 坏了').innerText(), /TypeError: 坏了\s+at /)
  if (process.argv[3]) {
    await listRow.getByRole('button', { name: /^收起 \(250\)/ }).click()
    await page.locator('.console-list').evaluate((el) => (el.scrollTop = 0))
    await page.locator('.console-pane').screenshot({ path: process.argv[3] })
  }
  console.log('已验证大数组分段、内置对象、Map 和报错堆栈。')

  assert.ok(await attach())
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.equal(await rows.count(), 7, '重新接入后日志重复')
  await userRow.getByRole('button', { name: /^展开 User/ }).click()
  await userRow.getByRole('button', { name: '展开 deep' }).waitFor()
  await page.evaluate(() => window.wavelock.debug({ kind: 'usbReload' }))
  await until(async () => (await rows.count()) === 14, '刷新后没有新日志')
  await userRow.first().getByRole('button', { name: '展开 tags' }).click()
  await userRow.first().getByText('网页已刷新或断开，这个对象不能再展开。').waitFor()
  await page.getByRole('button', { name: '清空控制台' }).click()
  assert.ok(await attach())
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.equal(await rows.count(), 0, '清空后重新接入又出现旧日志')
  console.log('已验证重新接入不重复、刷新后的提示和清空。')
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
console.log('手机控制台真机联调通过。')
