/** 真实 Electron 验收，只请求测试用的回环服务；跟随便携版参数时直接验证成品。 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { _electron as electron } from 'playwright-core'
import { checkEmptyRules, checkConnect, checkDevTools } from './interface.mjs'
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
const errors = []
const backend = createServer((request, response) => {
  response.setHeader('access-control-allow-origin', '*')
  if (request.url.split('?')[0] === '/') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<h1>隔离验证</h1>')
    return
  }
  if (request.url === '/other-origin') {
    response.writeHead(200).end('独立站点')
    return
  }
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ title: '本机开发服务', url: request.url, host: request.headers.host }))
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
      ['代理规则', '网络请求']
    )
    assert.equal(await button('项目调试').count(), 0)
    await button('启动代理').waitFor()
    assert.equal(await button('独立窗口').count(), 0)
    assert.equal(await button('暂停记录').count(), 0)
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
        extension: isPackaged ? resolve(executablePath, '..', '浏览器扩展') : resolve('extension')
      })
    if (process.argv.includes('--https-only')) {
      await testHttps()
      assert.deepEqual(errors, [])
      return
    }
    assert.equal((await snapshot()).proxy.isRunning, false)
    assert.equal((await snapshot()).target, null)
    await resize(1920, 1080)
    await shot('rules-large')
    await resize(1366, 768)
    await checkEmptyRules({ main, shot, button })
    await button('URL 转发').click()
    await button('填入示例').click()
    await hasText('http://localhost:5173/mock/users?id=1')
    await shot('editor')
    await main.keyboard.press('Escape')
    await button('批量导入').click()
    await button('填入示例').click()
    await shot('import')
    await button('预览规则').click()
    await button('确认导入').waitFor()
    await shot('import-review')
    await main.keyboard.press('Escape')
    assert.equal((await snapshot()).rules.length, 0)
    await resize(820, 560)
    await shot('home-small')
    await resize(1366, 768)
    await checkConnect({ main, shot, button, resize })
    await button('网络请求').click()
    assert.equal(await button('启动代理').count(), 0)
    await button('独立窗口').click()
    await button('打开窗口').waitFor()
    assert.equal(
      await main.locator('.page--workbench').evaluate((root) => getComputedStyle(root).backgroundColor),
      'rgb(255, 255, 255)'
    )
    await button('收起侧栏').waitFor()
    assert(
      await main.getByLabel('目标网址', { exact: true }).evaluate((input) => document.activeElement === input)
    )
    await shot('start')
    await resize(1920, 1080)
    await shot('large')
    await resize(820, 560)
    await button('展开侧栏').waitFor()
    await shot('small')
    await resize(1366, 768)
    await main.keyboard.press('Escape')
    await button('手机调试').click()
    await button('打开本地网页').waitFor()
    await main.keyboard.press('Escape')
    await button('独立窗口').click()
    await main.getByLabel('目标网址', { exact: true }).fill('http://127.0.0.1')
    await main.keyboard.press('Escape')
    await button('代理规则').click()
    await button('网络请求').click()
    await button('独立窗口').click()
    assert.equal(await main.getByLabel('目标网址', { exact: true }).inputValue(), '')
    await button('打开窗口').click()
    await main.getByRole('alert').waitFor()
    await main.getByLabel('目标网址', { exact: true }).fill('localhost:5173')
    await main.getByRole('alert').waitFor({ state: 'hidden' })
    await main.keyboard.press('Escape')
    await button('使用说明').click()
    await main.getByRole('dialog').waitFor()
    const topic = main.getByText('快捷键', { exact: true })
    await topic.click()
    await main.getByRole('dialog').getByText(/F12/).waitFor()
    assert.equal(await main.locator('details[open]:visible').count(), 1)
    await shot('help')
    await main.keyboard.press('Escape')

    await button('独立窗口').click()
    const demoWindow = app.waitForEvent('window', { timeout: 10000 })
    await button('试试本地示例').click()
    const demo = await demoWindow
    demo.setDefaultTimeout(5000)
    await hasText('午夜鲸声', demo)
    await hasText('/api/program')
    assert.equal(await demo.evaluate(() => typeof window.wavelock), 'undefined')
    assert.equal(await demo.evaluate(() => typeof window.require), 'undefined')
    await button('响应').click()
    const payload = main.locator('code.component--payload')
    await payload.filter({ hasText: '午夜鲸声' }).waitFor()
    assert.equal(JSON.parse(await payload.textContent()).title, '午夜鲸声')
    const state = await snapshot()
    assert(state.requests.some((row) => row.resource === 'document' && row.status === 200))
    assert(state.requests.some((row) => row.resource === 'image'))
    assert(state.requests.some((row) => row.resource === 'style'))
    assert(state.requests.some((row) => row.resource === 'script'))
    assert(state.requests.some((row) => row.resource === 'api'))
    const url = new URL(state.target.url)

    // 另一个客户端向同一地址发请求，不能混进记录。
    await fetch(new URL('/outside-window', url)).then((response) => response.text())
    await button('喜欢 7', demo).click()
    await hasText('/api/like')
    const afterLike = await snapshot()
    assert(!afterLike.requests.some((request) => request.url.includes('/outside-window')))
    await main.getByText('/api/like', { exact: true }).first().click()
    await button('请求').click()
    await payload.filter({ hasText: '986' }).waitFor()
    await button('模拟 503', demo).click()
    await hasText('/api/offline')
    await button('只看错误').click()
    assert.equal(await main.locator('.request-item').count(), 1)
    await button('只看错误').click()
    await main.getByRole('searchbox').fill('program')
    await main.getByText('/api/program', { exact: true }).first().click()
    await main.getByRole('searchbox').fill('')
    await button('响应').click()
    await button('用响应创建 Mock').waitFor()
    await shot('network')
    // 同一套筛选控件在侧栏和横排模式间切换，切换时保留选中请求和分类。
    await button('接口').click()
    assert.equal(await main.locator('.request-item').count(), 3)
    await button('收起侧栏').click()
    await main.locator('.request-panel .view--resource-nav').waitFor()
    assert.equal(await button('接口').getAttribute('aria-pressed'), 'true')
    await payload.filter({ hasText: '午夜鲸声' }).waitFor()
    await main.keyboard.press('Control+f')
    assert(await main.getByRole('searchbox').evaluate((field) => field === document.activeElement))
    await main.keyboard.press('Tab')
    await shot('collapsed')
    await button('展开侧栏').click()
    await main.locator('#request-filters .view--resource-nav').waitFor()
    assert.equal(await button('接口').getAttribute('aria-pressed'), 'true')
    await button('全部').click()
    await button('用响应创建 Mock').click()
    await main.getByRole('dialog').waitFor()
    await shot('rule')
    const json = main.getByLabel('返回内容')
    assert.equal(JSON.parse(await json.inputValue()).title, '午夜鲸声')
    await json.fill('{')
    await button('保存规则').click()
    await main.getByRole('alert').waitFor()
    await json.fill(JSON.stringify({ title: '新节目测试', likes: 42 }))
    await main.getByLabel('响应延迟').fill('75')
    await button('保存规则').click()
    await main.getByRole('dialog').waitFor({ state: 'detached' })
    await button('刷新节目', demo).click()
    await hasText('新节目测试', demo)
    await hasText('Mock')
    const mock = (await snapshot()).requests.findLast((row) => row.rule === 'mock')
    assert.equal(mock.status, 200)
    assert(mock.durationMs >= 65)

    await checkDevTools({ app, main, demo, button, snapshot, shot })
    await button('暂停记录').click()
    await button('继续记录').waitFor()
    assert.equal(await main.locator('.component--toast').count(), 0)
    const pausedCount = (await snapshot()).requests.length
    await button('喜欢 42', demo).click()
    await hasText('喜欢 9', demo)
    await button('刷新节目', demo).click()
    await hasText('喜欢 42', demo)
    assert.equal((await snapshot()).requests.length, pausedCount)
    await button('继续记录').click()
    await button('暂停记录').waitFor()
    await main.getByRole('button', { name: /代理规则/ }).click()
    await shot('rules')
    for (const name of [
      '独立窗口',
      '重开窗口',
      '手机调试',
      '结束独立调试',
      '暂停记录',
      '重新加载目标',
      '记录范围',
      '打开开发者工具'
    ]) {
      assert.equal(await button(name).count(), 0, name + ' 不能出现在规则页')
    }
    assert.equal(await main.locator('.view--network:visible').count(), 0)
    assert(!(await main.locator('.view--title-bar').innerText()).includes('午夜鲸声'))
    await main.keyboard.press('F12')
    await main.keyboard.press('F5')
    assert.equal((await snapshot()).target.isDevToolsOpen, false)
    await button('启动代理').waitFor()
    await main.keyboard.press('Control+f')
    assert.equal(await main.evaluate(() => document.activeElement.id), 'rule-search')
    await main.getByRole('switch', { name: /^启用 / }).click()
    await main.getByRole('switch', { name: /^启用 /, checked: false }).waitFor()
    await button('刷新节目', demo).click()
    await hasText('午夜鲸声', demo)
    await button('编辑').click()
    await button('URL 转发').click()
    await main.getByLabel('目标网址', { exact: true }).fill(origin)
    await main.getByLabel('用目标网址替换整个路径').uncheck()
    const enabled = main.getByRole('checkbox', { name: '启用规则', exact: true })
    await enabled.check()
    await button('保存规则').click()
    await main.getByRole('dialog').waitFor({ state: 'detached' })
    await button('刷新节目', demo).click()
    await hasText('本机开发服务', demo)
    await button('网络请求').click()
    await hasText('URL 转发')
    await main.getByText('/api/program', { exact: true }).first().click()
    await payload.filter({ hasText: 'station=986' }).waitFor()
    await shot('forward')
    await button('手机调试').click()
    await shot('mobile')
    await main.keyboard.press('Escape')
    await resize(820, 560)
    await button('展开侧栏').waitFor()
    await shot('network-compact')
    await button('展开侧栏').click()
    await main.locator('#request-filters .view--resource-nav').waitFor()
    await shot('network-narrow')
    assert(
      await main.locator('.request-panel').evaluate((panel) => panel.scrollWidth <= panel.clientWidth + 1)
    )
    assert(await main.locator('.view--title-bar').evaluate((bar) => bar.scrollWidth <= bar.clientWidth + 1))
    await button('编辑规则').click()
    await main.getByRole('dialog').waitFor()
    const save = button('保存规则')
    assert(
      await save.evaluate((button) => {
        const rect = button.getBoundingClientRect()
        return (
          rect.bottom <= innerHeight &&
          rect.top >= 0 &&
          button.contains(document.elementFromPoint(rect.left + 4, rect.bottom - 4))
        )
      })
    )
    await shot('rule-compact')
    await main.keyboard.press('Escape')
    await resize(1366, 768)

    await demo.close()
    await button('独立窗口').click()
    await button('重开窗口').waitFor()
    assert.equal((await snapshot()).notice, '')
    assert.equal(await main.locator('.component--toast').count(), 0)
    const reopen = app.waitForEvent('window', { timeout: 10000 })
    await button('重开窗口').click()
    const reopened = await reopen
    await hasText('本机开发服务', reopened)
    await button('清空记录').click()
    await main.getByRole('img', { name: '等待目标发出请求' }).waitFor()
    await shot('empty')
    await button('独立窗口').click()
    await button('重新加载目标').click()
    await main.keyboard.press('Escape')
    await hasText('/api/program')
    await button('独立窗口').click()
    await button('结束独立调试').click()
    await button('确认结束').waitFor()
    assert.equal(
      await button('确认结束').evaluate((node) => getComputedStyle(node).webkitAppRegion),
      'no-drag'
    )
    await shot('end-confirm')
    await button('确认结束').click()
    await main.getByRole('dialog').waitFor({ state: 'detached', timeout: 4000 })
    assert.equal(await button('网络请求').getAttribute('aria-pressed'), 'true')
    assert.equal((await snapshot()).target, null)
    await button('独立窗口').click()
    await button('打开窗口').waitFor()
    await assert.rejects(fetch(url, { signal: AbortSignal.timeout(1600) }))

    const manualWindow = app.waitForEvent('window', { timeout: 10000 })
    const secret = randomUUID()
    await main.getByLabel('目标网址', { exact: true }).fill(origin + '/?token=' + secret)
    await main.getByLabel('目标网址', { exact: true }).press('Enter')
    const manual = await manualWindow
    manual.setDefaultTimeout(6000)
    await hasText('隔离验证', manual)
    await hasText('同源和匹配规则')
    // 验证调试窗口确实可以请求另一个来源，同时不会对它抓包。
    const other = origin.replace('127.0.0.1', 'localhost') + '/other-origin'
    assert.equal(await manual.evaluate(async (target) => (await fetch(target)).text(), other), '独立站点')
    const manualState = await snapshot()
    assert(!manualState.requests.some((request) => request.url.includes('/other-origin')))
    assert.equal(manualState.rules[0].site, '@demo')
    assert(!manualState.requests.some((row) => row.rule))
    assert.equal(manualState.recent[0], origin)
    assert(!JSON.stringify(manualState).includes(secret))
    const directory = await app.evaluate(({ app }) => app.getPath('userData'))
    assert.equal(resolve(directory), profile)
    assert(!(await readFile(join(directory, 'profiles-v2.json'), 'utf8')).includes(secret))
    const exportPath = join(profile, 'export.json')
    await main.getByRole('searchbox').fill('no-such-request')
    await main.getByRole('img', { name: '没有符合条件的请求' }).waitFor()
    await button('导出摘要').click()
    const fileName = main.getByLabel('文件名', { exact: true })
    await fileName.fill('../bad')
    assert(await button('保存').isDisabled())
    // 在隔离的 Electron 实例内模拟系统文件夹选择器的取消动作。
    await app.evaluate(({ dialog }) => {
      const original = dialog.showOpenDialog
      dialog.showOpenDialog = async () => {
        dialog.showOpenDialog = original
        return { canceled: true, filePaths: [] }
      }
    })
    await fileName.fill('export')
    const folder = main.getByLabel('保存位置', { exact: true })
    await folder.selectOption('browse')
    await button('选择文件夹').click()
    await main.waitForFunction(() => !document.querySelector('dialog button[type=submit]')?.disabled)
    assert.equal(await fileName.inputValue(), 'export')
    await folder.selectOption('downloads')
    await fileName.fill('export.json')
    await shot('export')
    await button('保存').click()
    await hasText('已导出请求摘要，未包含请求头和正文。')
    const raw = await readFile(exportPath, 'utf8')
    await button('导出摘要').click()
    await fileName.fill('export')
    await button('保存').click()
    await hasText('文件已存在，请换个名称。')
    assert.equal(await readFile(exportPath, 'utf8'), raw)
    await button('取消').click()
    await button('重置筛选').click()
    assert.equal(await main.getByRole('searchbox').inputValue(), '')
    assert(!raw.includes(secret))
    assert(!raw.includes('隔离验证'))
    const exported = JSON.parse(raw)
    assert(exported.some((row) => row.resource === 'document' && row.status === 200))
    assert(exported.every((row) => !Object.keys(row).some((key) => /body|headers/i.test(key))))
    await button('独立窗口').click()
    await button('结束独立调试').click()
    await button('确认结束').click()
    await main.getByRole('dialog').waitFor({ state: 'detached' })
    await button('独立窗口').click()
    await button(origin).click()
    assert.equal(await main.getByLabel('目标网址', { exact: true }).inputValue(), origin)
    await shot('recent')
    await button('清空').click()
    await button('清空').waitFor({ state: 'detached' })
    await main.keyboard.press('Escape')
    await checkWorkspace({
      main,
      app,
      button,
      shot,
      snapshot,
      hasText,
      profile,
      origin,
      extension: isPackaged ? resolve(executablePath, '..', '浏览器扩展') : resolve('extension')
    })
    await testHttps()
    assert.deepEqual(errors, [])
    console.log(
      '桌面验收通过：目标隔离、真实请求、正文、筛选、Mock、暂停、转发、重开、清空、站点隔离、摘要导出、可视化规则、环境、端口冲突、手动代理、Edge 自动配置和脱敏。'
    )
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
