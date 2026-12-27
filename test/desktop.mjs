/** 真实 Electron 验收，只请求测试用的回环服务；跟随便携版参数时直接验证成品。 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { _electron as electron } from 'playwright-core'
import { checkRules, checkSettings } from './interface.mjs'
import { checkWorkspace } from './workspace.mjs'
import { checkHttps, checkRestoredCertificate } from './https-desktop.mjs'

const require = createRequire(import.meta.url)
const isPackaged = process.argv.includes('--packaged')
const executablePath = isPackaged
  ? resolve('release/WAVELOCK-' + require('../package.json').version + '/WAVELOCK.exe')
  : require('electron')
const profile = await mkdtemp(join(tmpdir(), 'wavelock-test-'))
const destination = resolve('.artifact/desktop')
await mkdir(destination, { recursive: true })
const args = ['--user-data-dir=' + profile, '--disable-backgrounding-occluded-windows']
if (!isPackaged) {
  args.push('.')
}
const extension = isPackaged ? resolve(executablePath, '..', '浏览器扩展') : resolve('extension')
const errors = []
const backend = createServer(async (request, response) => {
  let body = ''
  for await (const part of request) body += part
  response.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' })
  response.end(
    JSON.stringify({
      title: '本机开发服务',
      url: request.url,
      host: request.headers.host,
      body: body || undefined
    })
  )
})
await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + backend.address().port

const run = async (isRestart = false) => {
  const app = await electron.launch({ executablePath, args, timeout: 18000 })
  try {
    // 隔离导出目录，走完整保存表单也不会碰到用户的文件。
    await app.evaluate(({ app }, directory) => app.setPath('downloads', directory), profile)
    const main = await app.firstWindow({ timeout: 12000 })
    main.setDefaultTimeout(6000)
    await main.emulateMedia({ reducedMotion: 'reduce' })
    main.on('pageerror', (error) => errors.push(error.message))
    const button = (name, page = main) => page.getByRole('button', { name, exact: true })
    const snapshot = () => main.evaluate(async () => (await window.wavelock.snapshot()).data)
    const hasText = (text, page = main) => page.getByText(text, { exact: true }).first().waitFor()
    const shot = async (name) => {
      await main.evaluate(() => document.fonts.ready)
      await main.screenshot({
        path: join(destination, name + '.png'),
        scale: 'css',
        animations: 'disabled',
        timeout: 18000
      })
    }
    const resize = async (width, height) => {
      const win = await app.browserWindow(main)
      await win.evaluate((win, size) => win.setContentSize(...size), [width, height])
      await win.dispose()
      await main.waitForFunction(
        ([w, h]) => Math.abs(innerWidth - w) <= 1 && Math.abs(innerHeight - h) <= 1,
        [width, height]
      )
    }
    await button('代理规则').waitFor()
    assert.equal(await button('代理规则').getAttribute('aria-pressed'), 'true')
    assert.deepEqual(
      await main.locator('.tab-nav button').evaluateAll((items) => items.map((item) => item.ariaLabel)),
      ['代理规则', '网络请求', '控制台', '调试浏览器', '手机调试']
    )
    await button('启动代理').waitFor()
    await resize(1366, 768)
    if (isRestart) {
      await checkRestoredCertificate({ main, button, profile, snapshot, shot })
      assert.deepEqual(errors, [])
      return
    }
    const testHttps = () =>
      checkHttps({
        main,
        app,
        button,
        shot,
        snapshot,
        hasText,
        profile,
        resize,
        extension
      })
    if (process.argv.includes('--https-only')) {
      await testHttps()
      assert.deepEqual(errors, [])
      return
    }
    assert.equal((await snapshot()).proxy.isRunning, false)
    await resize(1920, 1080)
    await shot('rules-large')
    await resize(1366, 768)
    await checkRules({ main, shot, button, resize, snapshot })
    await checkSettings({ main, shot, button, resize, snapshot })
    await checkWorkspace({ main, app, button, shot, snapshot, hasText, resize, profile, origin, extension })
    await testHttps()
    assert.deepEqual(errors, [])
    console.log('桌面验收通过。')
  } catch (error) {
    for (const [index, page] of app.windows().entries()) {
      await page
        .screenshot({ path: join(destination, 'failure-' + index + '.png'), scale: 'css' })
        .catch(() => console.warn('窗口已关闭'))
    }
    throw error
  } finally {
    await app.close()
  }
}

try {
  await run()
  await run(true)
} finally {
  backend.close()
  backend.closeAllConnections()
  await rm(profile, { recursive: true, force: true, maxRetries: 5 })
}
