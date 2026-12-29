/** 内置浏览器界面检查：开发者工具停靠、网页快捷键和右键菜单。使用临时配置和本机网页。 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const entry = process.argv[2] ?? '.'
/** 传入目录时保存截图 */
const shots = process.argv[3]
const profile = await mkdtemp(join(tmpdir(), 'wavelock-browser-test-'))
const html = `<!doctype html><meta charset="utf-8"><title>右键验收</title>
<style>body{margin:0}a,input,p{position:absolute;left:20px;margin:0}</style>
<a href="/next" style="top:20px">下一页</a>
<input style="top:60px" value="内容">
<p id="target" style="top:110px">空白处</p>`
let hits = 0
const origin = createServer((request, response) => {
  if (request.url === '/') hits++
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(html)
})
await new Promise((resolve) => origin.listen(0, '127.0.0.1', resolve))
const url = 'http://127.0.0.1:' + origin.address().port + '/'
const app = await electron.launch({
  executablePath: require('electron'),
  args: ['--user-data-dir=' + profile, entry],
  timeout: 18000
})
const page = await app.firstWindow({ timeout: 12000 })
page.setDefaultTimeout(8000)
const errors = []
page.on('pageerror', (error) => errors.push(error.message))

/** 在主进程里找到测试网页，读取状态或发送真实输入。 */
const inPage = (action, input) =>
  app.evaluate(
    async ({ webContents }, { url, action, input }) => {
      const wc = webContents.getAllWebContents().find((item) => item.getURL() === url)
      if (!wc) return null
      if (action === 'state') {
        return {
          isOpen: wc.isDevToolsOpened() && Boolean(wc.devToolsWebContents),
          width: await wc.executeJavaScript('innerWidth'),
          height: await wc.executeJavaScript('innerHeight')
        }
      }
      if (action === 'key') {
        const target = input.tools ? wc.devToolsWebContents : wc
        target.focus()
        target.sendInputEvent({ type: 'keyDown', keyCode: input.key, modifiers: input.modifiers ?? [] })
        target.sendInputEvent({ type: 'keyUp', keyCode: input.key, modifiers: input.modifiers ?? [] })
      }
      if (action === 'menu') {
        globalThis.lastMenu = undefined
        const mouse = { ...input, button: 'right', clickCount: 1 }
        wc.sendInputEvent({ type: 'mouseDown', ...mouse })
        wc.sendInputEvent({ type: 'mouseUp', ...mouse })
      }
      return true
    },
    { url, action, input }
  )
const waitFor = async (name, check) => {
  const deadline = Date.now() + 8000
  let last
  while (Date.now() < deadline) {
    last = await check()
    if (last) return last
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('等待超时：' + name + ' ' + JSON.stringify(last))
}
const state = () => inPage('state')
const waitTools = (isOpen) =>
  waitFor(isOpen ? '开发者工具打开' : '开发者工具关闭', async () => {
    const value = await state()
    const isFull = value.width === full.width && value.height === full.height
    return value.isOpen === isOpen && isFull !== isOpen && value
  })
/** 网页刚换窗口、尚未重新绘制时会丢掉点击，没有弹出就再点一次。 */
const openMenu = (x, y) =>
  waitFor('右键菜单', async () => {
    await inPage('menu', { x, y })
    await new Promise((resolve) => setTimeout(resolve, 300))
    return app.evaluate(() => globalThis.lastMenu?.items.map((item) => item.label).filter(Boolean))
  })
const choose = (label) =>
  app.evaluate((_electron, label) => {
    globalThis.lastMenu.items.find((item) => item.label === label).click()
  }, label)
const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
let full

try {
  await page.getByRole('textbox', { name: '规则文本' }).waitFor()
  // 原生菜单会一直占住屏幕，这里只记录内容，再直接触发菜单项。
  await app.evaluate(({ Menu }) => {
    Menu.prototype.popup = function () {
      globalThis.lastMenu = this
    }
  })
  // 默认端口可能被正在运行的 WAVELOCK 占用，换成空闲端口。
  const free = createServer()
  await new Promise((resolve) => free.listen(0, '127.0.0.1', resolve))
  const port = free.address().port
  await new Promise((resolve) => free.close(resolve))
  const configured = await page.evaluate(
    (port) => window.wavelock.run({ kind: 'configure', port, isRecordingAll: false }),
    port
  )
  assert.ok(configured.success, JSON.stringify(configured))
  await page.keyboard.press('Control+3')
  const address = page.locator('#browser-url')
  await address.waitFor({ timeout: 20000 })
  await address.fill(url)
  await address.press('Enter')
  full = await waitFor('网页打开', async () => {
    const value = await state()
    return value?.width > 0 && value
  })
  const count = await windows()

  // 网页是原生图层，会盖住弹窗。弹窗打开时换成同位置的截图，关闭后换回网页。
  const viewLeft = () =>
    app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.at(-1).getBounds().x
    )
  const left = await viewLeft()
  await page.getByRole('button', { name: '代理设置', exact: true }).click()
  const still = page.locator('.still')
  await still.waitFor()
  await waitFor('网页让出位置', async () => (await viewLeft()) !== left)
  const [cover, host] = [await still.boundingBox(), await page.locator('.viewport-host').boundingBox()]
  assert.ok(Math.abs(cover.x - host.x) <= 1 && Math.abs(cover.width - host.width) <= 1, '截图应与网页对齐')
  await page.keyboard.press('Escape')
  await waitFor('网页回到原位', async () => (await viewLeft()) === left)
  await still.waitFor({ state: 'detached' })

  // 历史网址展开时网页让出位置，选中后重新打开。
  const historyButton = page.getByRole('button', { name: '历史网址' })
  const panel = page.locator('.view--url-history')
  await historyButton.click()
  await panel.getByRole('button', { name: url, exact: true }).waitFor()
  await waitFor('历史网址不被网页盖住', async () => (await viewLeft()) !== left)
  if (shots) await page.screenshot({ path: join(shots, 'history.png') })
  const visited = hits
  await panel.getByRole('button', { name: url, exact: true }).click()
  await waitFor('从历史打开网址', () => hits > visited)
  await waitFor('网页回到原位', async () => (await viewLeft()) === left)
  await address.press('ArrowDown')
  await waitFor('方向键选中历史网址', () =>
    panel.getByRole('button', { name: url, exact: true }).evaluate((item) => document.activeElement === item)
  )
  await page.keyboard.press('Escape')
  await waitFor('网页回到原位', async () => (await viewLeft()) === left)

  // 换成本机浏览器：主按钮是默认浏览器，其余放在菜单里。
  const { data } = await page.evaluate(() => window.wavelock.debug({ kind: 'browsers' }))
  console.log(JSON.stringify(data.browsers))
  if (data.browsers.length > 1) {
    await page.getByRole('button', { name: '选择其他浏览器' }).click()
    await page.getByRole('menuitem', { name: '换成 ' + data.browsers[1].name }).waitFor()
    await waitFor('菜单不被网页盖住', async () => (await viewLeft()) !== left)
    if (shots) await page.screenshot({ path: join(shots, 'browsers.png') })
    await page.keyboard.press('Escape')
    await waitFor('网页回到原位', async () => (await viewLeft()) === left)
  }

  await page.locator('[data-tip="开发者工具 (F12)"]').click()
  const docked = await waitTools(true)
  assert.equal(await windows(), count, '开发者工具不应另开窗口')
  await inPage('key', { key: 'F12', tools: true })
  await waitTools(false)
  await inPage('key', { key: 'F12' })
  await waitTools(true)
  await inPage('key', { key: 'I', modifiers: ['control', 'shift'] })
  await waitTools(false)

  const before = hits
  await inPage('key', { key: 'F5' })
  await waitFor('F5 刷新', () => hits === before + 1)
  await waitFor('刷新完成', async () => (await state())?.width === full.width)
  await inPage('key', { key: 'L', modifiers: ['control'] })
  await waitFor('Ctrl+L 聚焦地址栏', () =>
    address.evaluate((input) => document.hasFocus() && document.activeElement === input)
  )
  await address.press('F12')
  await waitTools(true)
  await address.press('F12')
  await waitTools(false)

  assert.deepEqual(await openMenu(300, 300), ['后退', '前进', '刷新', '复制网址', '检查'])
  assert.deepEqual(await openMenu(40, 70), ['撤销', '重做', '剪切', '复制', '粘贴', '全选', '检查'])
  await openMenu(30, 118)
  await choose('检查')
  await waitTools(true)
  assert.equal(await windows(), count, '检查不应另开窗口')
  await page.locator('[data-tip^="分离成单独的窗口"]').click()
  await waitFor('分离', async () => (await windows()) === count + 1)
  assert.equal((await state()).isOpen, true, '分离后开发者工具应保持打开')
  await page.getByRole('button', { name: /收回/ }).first().click()
  await waitFor('收回', async () => (await windows()) === count)
  await waitTools(true)
  const selected = await waitFor('检查选中元素', () =>
    app.evaluate(async ({ webContents }, url) => {
      const wc = webContents.getAllWebContents().find((item) => item.getURL() === url)
      const text = await wc.devToolsWebContents?.executeJavaScript(`(() => {
        const read = (root) => [...root.querySelectorAll('*')].flatMap((node) => [
          ...(node.matches('li.selected') ? [node.textContent] : []),
          ...(node.shadowRoot ? read(node.shadowRoot) : [])
        ])
        return read(document).join('')
      })()`)
      return text?.includes('target') && text
    }, url)
  )
  assert.match(selected, /target/)
  assert.deepEqual(await openMenu(30, 28), ['在新标签页中打开链接', '复制链接地址', '检查'])
  await choose('在新标签页中打开链接')
  await waitFor('新标签页打开链接', () =>
    app.evaluate(
      ({ webContents }, next) => webContents.getAllWebContents().some((item) => item.getURL() === next),
      url + 'next'
    )
  )
  // 最后真正换过去再换回来，窗口会短暂出现。
  for (const item of data.browsers.filter((item) => item.id !== 'custom')) {
    const reply = await page.evaluate(
      (channel) =>
        window.wavelock.run({ kind: 'managed', action: 'switchEngine', engine: 'external', channel }),
      item.id
    )
    assert.ok(reply.success, item.name + JSON.stringify(reply))
    await page.getByText('正在使用 ' + item.name).waitFor()
    const back = await page.evaluate(() =>
      window.wavelock.run({ kind: 'managed', action: 'switchEngine', engine: 'embedded' })
    )
    assert.ok(back.success, JSON.stringify(back))
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ full, docked, windows: count }))
} finally {
  await app.close().catch(() => undefined)
  origin.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
