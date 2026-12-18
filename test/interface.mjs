/** 用真实的窗口、表单和快捷键验收工作台交互，所有请求只发往内置本机示例。 */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'

const checkBubble = async (main, trigger) => {
  const tip = main.getByRole('tooltip')
  await trigger.hover()
  await tip.waitFor()
  const anchor = await trigger.boundingBox()
  const box = await tip.boundingBox()
  const size = await main.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  assert(box.x >= 0 && box.x + box.width <= size.width)
  assert(box.y >= 0 && box.y + box.height <= size.height)
  assert(box.y + box.height <= anchor.y || box.y >= anchor.y + anchor.height)
  const pointer = await tip.evaluate((node) => getComputedStyle(node, '::after').width)
  assert.equal(pointer, '8px')
  return tip
}

const checkEmptyRules = async ({ main, shot, button }) => {
  const empty = main.getByRole('img', { name: '暂无代理规则' })
  await empty.waitFor()
  assert.equal(await empty.innerText(), '')
  assert.equal(await main.locator('.view--rule-list article').count(), 0)
  assert(!(await main.locator('.view--rule-list').innerText()).includes('api.example.com'))
  await shot('home')
  const profile = main.getByLabel('切换环境')
  await profile.click()
  assert(
    await profile.evaluate(
      (node) => node.matches(':open') && getComputedStyle(node).appearance === 'base-select'
    )
  )
  await shot('profile-menu')
  await main.keyboard.press('Escape')
  await checkBubble(main, button('批量导入'))
  await button('新建规则').click()
  const dialog = main.getByRole('dialog')
  await dialog.waitFor()
  assert.equal(await dialog.locator('form').evaluate((form) => form.noValidate), true)
  assert.equal(await dialog.locator('.preview').count(), 0)
  await shot('rule-blank')
  await button('保存规则').click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(await main.getByLabel('原地址', { exact: true }).getAttribute('aria-invalid'), 'true')
  await shot('rule-error')
  await main.keyboard.press('Escape')
  await button('新建规则').click()
  const choices = main.getByLabel('匹配范围', { exact: true })
  await choices.click()
  await shot('select-menu')
  await main.keyboard.press('Escape')
  assert(await dialog.isVisible())
  const trigger = button('域名映射')
  const tip = await checkBubble(main, trigger)
  await shot('rule-tip')
  // 截图期间窗口焦点和悬停可能变化。单独验证气泡可见时的 Esc 行为。
  await main.mouse.move(20, 30)
  await tip.waitFor({ state: 'hidden' })
  await trigger.hover()
  await tip.waitFor()
  await main.keyboard.press('Escape')
  await tip.waitFor({ state: 'hidden' })
  assert(await dialog.isVisible())
}

const checkConnect = async ({ main, shot, button, resize }) => {
  const panel = main.locator('.view--rule-list')
  const browserTip = button('浏览器接入说明')
  await panel.waitFor()
  assert.equal(await main.locator('.tab-nav button').count(), 2)
  assert.equal(await main.locator('.view--network:visible,.view--target-bar:visible').count(), 0)
  await button('HTTPS 范围').click()
  const toggle = main.getByRole('switch', { name: '允许 HTTPS' })
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  const address = main.getByLabel('HTTPS 调试站点')
  await address.fill('http://other.test:5173')
  await main.getByRole('alert').filter({ hasText: 'localhost' }).waitFor()
  await address.fill('localhost:5173')
  await shot('project-input')
  assert.equal(await main.locator('.view--side-bar').getByRole('switch', { name: '允许 HTTPS' }).count(), 1)
  await button('开启 HTTPS').click()
  await button('安装并继续').waitFor()
  assert.doesNotMatch(await main.getByRole('dialog').innerText(), /localhost|验证站点|调试范围|30 天/)
  assert.match(await main.getByRole('dialog').innerText(), /安装一次/)
  await shot('project-install')
  await main.keyboard.press('Escape')
  await main.getByRole('dialog').waitFor({ state: 'detached' })
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await button('HTTPS 范围').click()
  assert.equal(await address.inputValue(), '')
  await main.keyboard.press('Escape')
  await resize(820, 560)
  assert(
    await panel.evaluate(
      (node) => node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1
    )
  )
  await button('展开侧栏').waitFor()
  assert(await toggle.isVisible())
  await toggle.click()
  await button('安装并继续').waitFor()
  await main.keyboard.press('Escape')
  await main.getByRole('dialog').waitFor({ state: 'detached' })
  await shot('project-small')
  await resize(1366, 768)
  await button('接入方式').click()
  assert.equal(await main.getByRole('radio').count(), 0)
  await shot('connect')
  const tip = await checkBubble(main, browserTip)
  assert((await tip.innerText()).includes('按规则接入'))
  await shot('connect-tip')
  await tip.hover()
  assert(await tip.isVisible())
  await main.mouse.move(30, 32)
  await tip.waitFor({ state: 'hidden' })
  const field = main.getByLabel('代理端口')
  await field.focus()
  await main.keyboard.press('Shift+Tab')
  assert(await button('本机代理说明').evaluate((node) => node === document.activeElement))
  await tip.waitFor()
  await main.keyboard.press('Escape')
  await tip.waitFor({ state: 'hidden' })
  await resize(820, 560)
  await shot('connect-small')
  assert(
    await main
      .locator('.view--proxy-settings')
      .evaluate(
        (node) => node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1
      )
  )
  await checkBubble(main, button('手动设置说明'))
  await shot('tip-small')
  await resize(1366, 768)
  await tip.waitFor({ state: 'hidden' })
  await button('保存端口').click()
  console.log('空列表、下拉菜单、校验、气泡边界、悬停、键盘与 Esc 验收通过。')
}

/** Electron 的窗口快捷键在 DOM 事件前处理，直接向目标窗口派发原生输入。 */
const checkDevTools = async ({ app, main, demo, button, snapshot, shot }) => {
  const win = await app.browserWindow(demo)
  const workbench = await app.browserWindow(main)
  const open = button('打开开发者工具')
  const close = button('关闭开发者工具')
  const press = async (keyCode, modifiers = []) => {
    await win.evaluate(
      (view, key) => {
        view.focus()
        view.webContents.sendInputEvent({ type: 'keyDown', ...key })
        view.webContents.sendInputEvent({ type: 'keyUp', ...key })
      },
      { keyCode, modifiers }
    )
  }
  const checkOpen = async () => {
    await close.waitFor({ timeout: 10000 })
    assert(
      await win.evaluate(
        (view) => view.webContents.isDevToolsOpened() && view.webContents.debugger.isAttached()
      )
    )
    assert(!(await workbench.evaluate((view) => view.webContents.isDevToolsOpened())))
  }
  try {
    await button('独立窗口').click()
    await open.waitFor()
    assert.equal(await win.evaluate((view) => view.isMenuBarVisible()), false)
    await press('F12', ['shift'])
    assert(!(await win.evaluate((view) => view.webContents.isDevToolsOpened())))
    await press('F12')
    await checkOpen()
    const style = await demo.evaluate(async () => (await fetch('/radio.css?devtools=style')).text())
    assert(style.includes('.operation-btn'))
    await main.waitForFunction(async () =>
      (await window.wavelock.snapshot()).data.requests.some(
        (item) => item.url.includes('devtools=style') && item.status === 200 && !item.rule
      )
    )
    const page = await demo.evaluate(async () => await (await fetch('/api/program?devtools=1')).json())
    assert.equal(page.title, '新节目测试')
    await main.waitForFunction(async () =>
      (await window.wavelock.snapshot()).data.requests.some(
        (item) => item.url.includes('devtools=1') && item.status === 200 && item.rule === 'mock'
      )
    )
    const state = await snapshot()
    assert(!state.requests.some((item) => item.error === '浏览器未提供网络标识'))
    await shot('tools-bar')
    const preview = await win.evaluate(async (b) =>
      (await b.webContents.devToolsWebContents.capturePage()).toPNG().toString('base64')
    )
    await writeFile('.artifact/desktop/tools-window.png', Buffer.from(preview, 'base64'))
    // 实际按键会交给停靠面板，必须检查面板拿到焦点后的第二次 F12。
    await win.evaluate((view) => {
      view.focus()
      const tools = view.webContents.devToolsWebContents
      tools.focus()
      tools.sendInputEvent({ type: 'keyDown', keyCode: 'F12' })
      if (!tools.isDestroyed()) tools.sendInputEvent({ type: 'keyUp', keyCode: 'F12' })
    })
    await open.waitFor()
    await press('I', ['control', 'shift'])
    await checkOpen()
    await close.click()
    await open.waitFor()
    await open.click()
    await checkOpen()
    await main.keyboard.press('Escape')
    await main.getByRole('dialog').waitFor({ state: 'detached' })
    await main.keyboard.press('F12')
    await button('独立窗口').click()
    await open.waitFor()
    assert(
      await win.evaluate(
        (view) => !view.webContents.isDevToolsOpened() && view.webContents.debugger.isAttached()
      )
    )
    await main.keyboard.press('Escape')
    await main.getByRole('dialog').waitFor({ state: 'detached' })
    console.log('F12、Ctrl + Shift + I 与独立窗口菜单已验证，打开工具后抓取和改写仍生效。')
  } finally {
    await workbench.dispose()
    await win.dispose()
  }
}

export { checkEmptyRules, checkConnect, checkDevTools }
