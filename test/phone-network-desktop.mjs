/**
 * 手机自动接入与「网络」标签的界面测试。用假的 adb 代替真实手机，不修改任何手机或系统代理。
 * 用法：node test/phone-network-desktop.mjs [主进程入口] [截图目录]，默认使用 out/ 的构建结果。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const [entry = '.', shots] = process.argv.slice(2)
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, message) => {
  for (let i = 0; i < 80; i++) {
    const value = await check()
    if (value) return value
    await delay(100)
  }
  assert.fail(message)
}

const root = await mkdtemp(join(tmpdir(), 'wavelock-phone-network-'))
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
const plug = (isPlugged) => writeFile(join(root, 'devices.txt'), isPlugged ? 'TEST1\tdevice\n' : '')
const log = async () => (await readFile(join(root, 'log.txt'), 'utf8')).split('\n')
const count = async (text) => (await log()).filter((line) => line.includes(text)).length
await writeFile(join(root, 'log.txt'), '')
await plug(true)

const origin = createServer((req, res) => {
  if (req.url === '/page') {
    res.writeHead(200, { 'content-type': 'text/html' })
    return res.end('<html><head></head><body></body></html>')
  }
  res.writeHead(req.url.includes('missing') ? 404 : 200, { 'content-type': 'application/json' })
  res.end('{"from":"origin"}')
})
await new Promise((resolve) => origin.listen(0, '127.0.0.1', resolve))
const site = 'http://127.0.0.1:' + origin.address().port

const launch = () =>
  electron.launch({
    executablePath: require('electron'),
    args: ['--user-data-dir=' + join(root, 'profile'), entry],
    env: { ...process.env, PATH: root + ';' + process.env.PATH },
    timeout: 18000
  })
/** 手机上的代理地址由 adb 映射到电脑，直接访问映射的目标端口等同于手机发出请求。 */
const send = async (path, port) => {
  const target =
    port ?? Number(/ tcp:(\d+)$/.exec((await log()).findLast((line) => / reverse tcp:/.test(line)))[1])
  await new Promise((resolve, reject) =>
    request({ host: '127.0.0.1', port: target, path: site + path, agent: false }, (res) =>
      res.resume().on('end', resolve)
    )
      .on('error', reject)
      .end()
  )
}

let app = await launch()
try {
  let page = await app.firstWindow({ timeout: 12000 })
  page.setDefaultTimeout(8000)
  await app.evaluate(
    async ({ nativeImage }, path) => {
      const size = { width: 540, height: 1170 }
      const image = nativeImage.createFromBitmap(Buffer.alloc(size.width * size.height * 4, 0xf4), size)
      await process.getBuiltinModule('node:fs/promises').writeFile(path, image.toPNG())
    },
    join(root, 'screen.png')
  )
  const command = (value) =>
    page.evaluate(async (input) => {
      const reply = await window.wavelock.run(input)
      if (!reply.success) throw new Error(reply.message)
    }, value)
  const snapshot = () => page.evaluate(async () => (await window.wavelock.snapshot()).data)
  await command({ kind: 'startProxy', isAutomatic: true })
  const { port } = (await snapshot()).proxy
  await delay(300)
  assert.equal(await count('track-devices'), 0, '没有接入过手机时不应监听')

  await page.getByRole('button', { name: '手机调试' }).click()
  const pane = page.getByRole('tab', { name: /^网络/ })
  await pane.click()
  await page.locator('.view--phone-network').getByRole('button', { name: '开启 USB 代理' }).click()
  await page.getByRole('button', { name: 'USB 代理 :' + port }).waitFor()
  assert.equal(await count('settings put global http_proxy 127.0.0.1:' + port), 1)
  await page.getByRole('button', { name: '记录全部请求' }).click()
  await page.getByText('在左侧操作手机，发出的请求会实时显示在这里。').waitFor()

  const list = page.getByLabel('手机请求', { exact: true })
  const screen = page.getByRole('img', { name: '手机实时预览画面' })
  await screen.waitFor()
  await send('/api/before')
  await send('/api/from-pc', port)
  await delay(20)
  await screen.click({ position: { x: 60, y: 60 } })
  await delay(50)
  await send('/api/tap?id=1')
  await send('/api/missing')
  await list.getByText('/api/missing').waitFor()
  await until(async () => (await snapshot()).requests.length === 4, '请求没有全部记录')
  const texts = await list.locator('.action-row, .request-row .path').allTextContents()
  assert.deepEqual(
    texts.map((text) =>
      text
        .trim()
        .replace(/^[\d:]+\s*/, '')
        .replace(/\s+/g, '')
    ),
    ['/api/before', '点击2条请求', '/api/tap?id=1', '/api/missing']
  )
  if (shots) await page.screenshot({ path: join(shots, 'network.png') })

  await list.getByText('/api/tap?id=1').click()
  const detail = page.getByLabel('请求详情').filter({ visible: true })
  await detail.getByRole('button', { name: '响应', exact: true }).click()
  await detail.getByText('origin').waitFor()
  assert.ok(await screen.isVisible(), '查看详情时手机画面应保留')
  if (shots) await page.screenshot({ path: join(shots, 'detail.png') })
  await detail.getByRole('button', { name: '关闭详情' }).click()

  await page.getByRole('button', { name: /^错误/ }).click()
  assert.equal(await list.locator('.request-row').count(), 1)
  await page.getByRole('button', { name: '全部', exact: true }).filter({ visible: true }).click()
  await page.getByRole('button', { name: '清空手机请求' }).click()
  assert.equal(await list.locator('.request-row').count(), 0)
  assert.equal((await snapshot()).requests.length, 4, '清空只影响手机页的显示')
  console.log('已验证请求与操作按时间分组、只含手机请求、详情、筛选和清空。')

  await writeFile(
    join(root, 'front.txt'),
    'topResumedActivity=ActivityRecord{1 u0 com.tencent.mobileqq/.activity.QQBrowserActivity t1}\n'
  )
  await page.getByRole('tab', { name: '控制台' }).click()
  await page.getByText('QQ 不允许使用开发者工具').waitFor()
  await page.getByRole('tab', { name: '控制台' }).click()
  const dialog = page.getByRole('dialog', { name: '读取网页日志' })
  await dialog.waitFor()
  if (shots) await page.screenshot({ path: join(shots, 'log-dialog.png') })
  await dialog.getByRole('button', { name: '取消' }).click()
  assert.equal((await snapshot()).ruleText, '', '取消后不应修改规则')
  await page.getByRole('tab', { name: '控制台' }).click()
  assert.equal(await dialog.count(), 0, '取消过的 App 不应重复弹出')

  const { activeId, ruleRevision } = await snapshot()
  const rule = 'app.test 127.0.0.1:' + origin.address().port
  await command({ kind: 'editRules', profileId: activeId, revision: ruleRevision, text: rule })
  await page.getByRole('button', { name: '设置 HTTPS 范围' }).waitFor()
  await page.getByRole('button', { name: '添加网页' }).click()
  assert.ok(await dialog.getByRole('checkbox', { name: 'app.test' }).isChecked())
  await dialog.getByLabel('其他网页').fill('https://other.test/path?a=1')
  if (shots) await page.screenshot({ path: join(shots, 'log-sites.png') })
  await dialog.getByRole('button', { name: '添加到规则' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(
    (await snapshot()).ruleText,
    ['https://other.test log://phone', rule, 'app.test log://phone'].join('\n')
  )

  /** 打开网页并回传一条日志，模拟插入网页的脚本。 */
  const visit = async (text, target) => {
    const call = (path, options = {}, body = '') =>
      new Promise((resolve, reject) =>
        request(
          {
            host: '127.0.0.1',
            port: target,
            path: 'http://app.test' + path,
            agent: false,
            ...options,
            headers: { host: 'app.test', accept: 'text/html', ...options.headers }
          },
          async (res) => resolve(Buffer.concat(await Array.fromAsync(res)).toString())
        )
          .on('error', reject)
          .end(body)
      )
    const endpoint = /data-endpoint="([^"]+)"/.exec(await call('/page'))[1]
    await call(
      endpoint,
      { method: 'POST', headers: { origin: 'http://app.test', 'content-type': 'application/json' } },
      JSON.stringify({ path: '/page', frame: false, nodes: [], entries: [{ level: 'error', text }] })
    )
  }
  await visit('电脑上的报错', port)
  await visit(
    '手机上的报错',
    Number(/ tcp:(\d+)$/.exec((await log()).findLast((line) => / reverse tcp:/.test(line)))[1])
  )
  const phoneLogs = page.getByLabel('手机网页日志')
  await phoneLogs.getByText('手机上的报错').waitFor()
  assert.equal(await phoneLogs.getByText('电脑上的报错').count(), 0, '只显示手机网页的日志')
  if (shots) await page.screenshot({ path: join(shots, 'logs.png') })
  console.log('已验证不能调试的 App 会提示添加 log 规则，并显示手机网页日志。')

  await plug(false)
  await until(async () => !(await snapshot()).usb, '拔线后仍显示已接入')
  await plug(true)
  await until(async () => (await snapshot()).usb, '重新插上后没有自动接入')
  await page.getByRole('button', { name: 'USB 代理 :' + port }).waitFor()
  await command({ kind: 'stopProxy' })
  assert.equal((await snapshot()).usb, null)
  const connects = await count('settings put global http_proxy 127.0.0.1:' + port)
  assert.equal(connects, 2)
  await delay(400)
  assert.equal(await count('settings put global http_proxy 127.0.0.1:' + port), connects, '停止后不应再接入')
  await app.close()

  app = await launch()
  page = await app.firstWindow({ timeout: 12000 })
  page.setDefaultTimeout(8000)
  assert.equal((await snapshot()).usb, null)
  await command({ kind: 'startProxy' })
  await until(async () => (await snapshot()).usb, '重新打开应用后没有自动接入')
  await page.getByRole('button', { name: '手机调试' }).click()
  await page.getByRole('button', { name: 'USB 代理 :' + port }).click()
  await page.getByRole('button', { name: '开启 USB 代理' }).first().waitFor()
  await plug(false)
  await delay(200)
  await plug(true)
  await delay(400)
  assert.equal((await snapshot()).usb, null, '主动断开后不应再自动接入')
  console.log('已验证插拔、停止代理、重新打开应用和主动断开。')
} finally {
  await app.close().catch(() => undefined)
  origin.close()
  await delay(300)
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
console.log('手机自动接入与网络标签测试通过。')
