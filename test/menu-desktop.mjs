/** 在临时用户目录中验证上下文菜单，使用回环服务和模拟剪贴板，不读写个人数据。 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const profile = await mkdtemp(join(tmpdir(), 'wavelock-menu-ui-'))
const logo = await readFile('src/assets/image/logo--wave.png')
const sample =
  '{"result":{"name":"WAVELOCK","userId":9007199254740993123,"token":"private-value"},"tags":["本机","联调"]}'
const script = 'export default "/icon.webp"\n//# sourceMappingURL=data:application/json;base64,e30='
const origin = createServer((req, res) => {
  req.resume()
  const send = (type, value) =>
    res
      .writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', 'set-cookie': 'private-cookie' })
      .end(value)
  if (req.url === '/logo.png') return send('image/png', logo)
  if (req.url === '/icon.webp?import') return send('text/javascript', script)
  if (req.url === '/empty') return res.writeHead(204).end()
  if (req.url === '/error') return res.writeHead(503).end()
  send('application/json', sample)
})
origin.listen(0, '127.0.0.1')
await once(origin, 'listening')
const target = '127.0.0.1:' + origin.address().port
const first = 'api.dev.test  ' + target + '  excludeFilter://*/shared/*'
const second = 'assets.dev.test ' + target
const rules = [first, second, '# mock.dev.test ' + target].join('\n')
const app = await electron.launch({
  executablePath: require('electron'),
  args: ['--user-data-dir=' + profile, '--disable-backgrounding-occluded-windows', '.'],
  timeout: 18000
})
const page = await app.firstWindow({ timeout: 12000 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.setDefaultTimeout(8500)
const button = (name) => page.getByRole('button', { name, exact: true })
const shot = (name) =>
  page.screenshot({
    path: '.artifact/desktop/menu-' + name + '.png',
    scale: 'css',
    animations: 'disabled'
  })
const run = async (input) => {
  const result = await page.evaluate((input) => window.wavelock.run(input), input)
  assert.equal(result.success, true, JSON.stringify(result))
}
const send = (port, path, data, host = 'api.dev.test') =>
  new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        path: 'http://' + host + path,
        method: data ? 'POST' : 'GET',
        headers: {
          host,
          ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {})
        },
        agent: false
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => resolve(Buffer.concat(chunks)))
        res.on('error', reject)
      }
    )
    req.on('error', reject)
    req.setTimeout(12000, () => req.destroy(new Error('本机代理超时')))
    req.end(data)
  })

const snapshot = () => page.evaluate(async () => (await window.wavelock.snapshot()).data)
const menu = page.getByRole('menu').first()
const item = (name) => page.getByRole('menuitem', { name, exact: true })
const click = async (name) => item(name).click()
const esc = () => page.keyboard.press('Escape')
const right = async (locator, position) => {
  await locator.click({ button: 'right', position })
  await menu.waitFor()
}
const written = () => page.evaluate(() => window.menuCopied)
const copyCheck = async (label, expected) => {
  await click(label)
  await page.waitForFunction((value) => window.menuCopied === value, expected)
}
const cm = page.getByRole('textbox', { name: '规则文本' })
const rows = page.locator('.rule-item')
const list = page.locator('.request-item')
const httpRow = (name) => list.filter({ hasText: name }).first()
const body = page.locator('.view--body-viewer')
const saved = async (value) =>
  page.waitForFunction(async (text) => (await window.wavelock.snapshot()).data.ruleText === text, value)
try {
  await cm.waitFor()
  await cm.focus()
  console.log(
    '粘贴能力',
    await page.evaluate(async () => ({
      command: document.queryCommandEnabled('paste'),
      read: (await navigator.permissions.query({ name: 'clipboard-read' })).state
    }))
  )
  await page.evaluate(() => {
    window.menuCopied = ''
    window.menuRead = 0
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          window.menuCopied = value
        },
        readText: async () => {
          window.menuRead++
          return '# demo.dev.test 127.0.0.1:8012'
        },
        write: async (items) => {
          window.menuCopied = (await items[0].getType('image/png')).type
        }
      }
    })
    const command = document.execCommand.bind(document)
    document.execCommand = (kind, ...args) => (kind === 'paste' ? false : command(kind, ...args))
  })
  const state = await snapshot()
  await run({ kind: 'editRules', text: rules, profileId: state.activeId, revision: state.ruleRevision })
  await rows.nth(2).waitFor()
  await right(page.locator('.profile-select'))
  assert.equal(await item('删除环境…').isDisabled(), true)
  await esc()
  // 单条规则只在规则页开关，侧栏不重复列出。
  const ruleSwitch = rows.first().getByRole('switch')
  const enabled = await ruleSwitch.getAttribute('aria-checked')
  await ruleSwitch.click()
  await rows
    .first()
    .getByRole('switch', { checked: enabled !== 'true' })
    .waitFor()
  await page.waitForFunction(async (text) => (await window.wavelock.snapshot()).data.ruleText !== text, rules)
  await ruleSwitch.click()
  await saved(rules)
  assert.equal(
    await page
      .locator('.view--side-bar')
      .getByRole('switch', { name: /^启用 / })
      .count(),
    0
  )
  const press = (name) => page.getByRole('button', { name, exact: true }).click()
  await press('代理设置')
  await press('复制自动配置地址')
  const pac = 'http://127.0.0.1:' + state.proxy.port + '/proxy.pac'
  await page.waitForFunction((value) => window.menuCopied === value, pac)
  const field = page.getByLabel('代理端口')
  await press('随机换一个端口')
  const chosen = Number(await field.inputValue())
  assert.notEqual(chosen, state.proxy.port)
  await press('保存端口')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal((await snapshot()).proxy.port, chosen)
  assert.equal((await snapshot()).proxy.isRunning, false)
  await right(rows.first().locator('.option-btn').first())
  await copyCheck('复制过滤条件', 'excludeFilter://*/shared/*')
  await right(rows.first().locator('.condition'))
  await shot('rule')
  await copyCheck('复制规则原文', first)
  await right(rows.nth(2).locator('.condition'))
  await click('启用规则')
  await saved(rules.replace('# mock', 'mock'))
  await right(rows.nth(2))
  await click('停用规则')
  await saved(rules)
  await right(rows.nth(1))
  await click('删除规则…')
  await button('确认删除').waitFor()
  await button('取消').click()
  await saved(rules)
  await right(rows.nth(1))
  await click('定位到文本')
  await page.keyboard.press('Control+a')
  await right(cm.locator('.cm-line').nth(1), { x: 15, y: 9 })
  await shot('editor')
  await page.keyboard.press('Home')
  await esc()
  assert.equal(await cm.evaluate((node) => node === document.activeElement), true)
  await right(cm.locator('.cm-line').nth(1), { x: 15, y: 9 })
  await click('注释所选行')
  await saved('# ' + first + '\n# ' + second + '\n# mock.dev.test ' + target)
  await right(cm.locator('.cm-line').first(), { x: 12, y: 10 })
  await click('撤销')
  await saved(rules)
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Enter')
  await right(cm.locator('.cm-line').last(), { x: 5, y: 8 })
  assert.equal(await page.evaluate(() => window.menuRead), 0)
  await click('粘贴')
  await saved(rules + '\n# demo.dev.test 127.0.0.1:8012')
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  await saved(rules)
  console.log('环境、代理地址、规则原文、启停与取消删除、编辑器多选注释和撤销粘贴通过')

  await run({ kind: 'startProxy', isAutomatic: true })
  const port = (await snapshot()).proxy.port
  assert.ok(port && port !== 8899)
  await button('网络请求').click()
  assert.deepEqual(await send(port, '/logo.png', null, 'assets.dev.test'), logo)
  await send(port, '/icon.webp?import', null, 'assets.dev.test')
  await send(port, '/empty')
  await send(port, '/error')
  await send(port, '/api/user?lang=zh-CN&lang=en', '{"name":"demo","password":"private-password"}')
  const record = httpRow('/api/user')
  await record.waitFor()

  await record.click()
  await list.nth(2).click({ modifiers: ['Shift'] })
  assert.equal(await page.locator('.request-item.is-selected').count(), 3)
  await list.last().click({ modifiers: ['Control'] })
  assert.equal(await page.locator('.request-item.is-selected').count(), 4)
  await right(list.last())
  await copyCheck('复制选中域名', 'api.dev.test\nassets.dev.test')
  await right(list.nth(1))
  await click('标记所选请求')
  assert.equal(await page.locator('.request-item .star').count(), 4)
  await right(list.nth(2))
  await click('取消所选标记')
  await right(record)
  await click('取消多选')
  assert.equal(await page.locator('.request-item.is-selected').count(), 0)
  await right(record.locator('.status'))
  await copyCheck('复制状态', '200')
  await right(record.locator('.path'))
  await item('复制更多').hover()
  await item('复制响应体').waitFor()
  await shot('request')
  await click('复制响应体')
  assert.match(await written(), /private-value/)
  assert.match(await written(), /9007199254740993123/)
  await right(record)
  await click('标记请求')
  await record.getByLabel('已标记').waitFor()
  await button('只看标记').click()
  assert.equal(await list.count(), 1)
  await button('只看标记').click()
  await right(record)
  await click('筛选请求')
  await click('只看此域名')
  assert.equal(await list.count(), 3)
  await right(record)
  await click('筛选请求')
  await click('隐藏此域名')
  assert.equal(await list.count(), 2)
  await button('清除域名筛选').click()
  await right(page.locator('.row--head .size'))
  await click('大小降序')
  assert.match(await list.first().innerText(), /logo\.png/)
  await right(page.locator('.row--head .size'))
  await click('恢复时间顺序')
  assert.match(await list.first().innerText(), /api\/user/)
  await right(record)
  await click('检查规则匹配')
  assert.equal(await page.getByLabel('检查请求方法').inputValue(), 'POST')
  assert.match(await page.getByLabel('待检查网址').inputValue(), /api\/user\?lang=zh-CN/)
  await page.locator('.view--rule-check .report').first().waitFor()
  await right(page.getByLabel('待检查网址'))
  await page.getByRole('menu', { name: '文本编辑' }).waitFor()
  await item('全选').first().waitFor()
  await esc()
  await button('完成').click()
  await right(record)
  await click('定位命中规则')
  await rows.first().waitFor()
  await right(rows.first())
  await click('查看命中请求')
  await page.getByLabel('清除规则筛选').waitFor()
  assert.equal(await list.count(), 3)
  await button('清除规则筛选').click()
  console.log('命中规则与请求双向定位、检查、筛选、排序、标记和完整复制通过')

  await right(record)
  await click('查看详情')
  await click('响应')
  const code = body.locator('code').first()
  await code.waitFor()
  await right(code)
  await esc()
  await right(code.locator('.is-value').filter({ hasText: '9007199' }))
  await shot('json')
  await copyCheck('复制字段值', '9007199254740993123')
  await right(code.locator('.is-string').filter({ hasText: 'WAVELOCK' }))
  await copyCheck('复制字段名', 'name')
  await right(code.locator('.is-key').filter({ hasText: 'tags' }))
  await click('复制字段值')
  assert.deepEqual(JSON.parse(await written()), ['本机', '联调'])
  await right(code)
  await copyCheck('复制完整原文', sample)
  await right(code)
  await click('复制格式化 JSON')
  assert.match(await written(), /\n  "result": \{/)
  assert.match(await written(), /private-value/)
  await right(code)
  await click('查看原文')
  await button('原文').waitFor()
  assert.equal(await code.textContent(), sample)
  const header = page.locator('.component--field-list .key').filter({ hasText: 'cache-control' })
  await right(header)
  await copyCheck('复制字段名', 'cache-control')
  await right(page.locator('.component--field-list .value').filter({ hasText: 'no-cache' }))
  await copyCheck('复制字段值', 'no-cache')
  await right(page.locator('.group .subtitle').filter({ hasText: '响应头' }))
  await click('复制全部响应头')
  assert.match(await written(), /cache-control: no-cache/)
  assert.match(await written(), /private-cookie/)
  await button('请求').click()
  await right(page.locator('.group .subtitle').filter({ hasText: '查询参数' }))
  await copyCheck('复制全部查询参数', 'lang=zh-CN&lang=en')
  await right(body.locator('code').first())
  await click('复制完整原文')
  assert.match(await written(), /private-password/)
  await button('响应').click()
  await httpRow('/icon.webp').click()
  const map = page.locator('.source-map')
  await right(map)
  await copyCheck('仅复制脚本', 'export default "/icon.webp"')
  await right(map)
  await click('复制 Source Map')
  assert.match(await written(), /base64,e30=/)
  await httpRow('/logo.png').click()
  const picture = page.getByAltText('图片预览')
  await page.locator('.dimensions').waitFor()
  const size = await picture.boundingBox()
  await right(picture, { x: size.width - 4, y: size.height - 8 })
  await shot('image')
  const bounds = await menu.boundingBox()
  const screen = await page.evaluate(() => [innerWidth, innerHeight])
  assert.ok(bounds.x + bounds.width < screen[0] && bounds.y + bounds.height < screen[1])
  await click('复制图片')
  await page.waitForFunction(() => window.menuCopied === 'image/png')
  await right(picture)
  await click('复制 Data URL')
  assert.equal(await written(), 'data:image/png;base64,' + logo.toString('base64'))
  await right(picture)
  await click('原始尺寸')
  await body.locator('.is-zoomed').waitFor()
  console.log('正文原文、格式化 JSON、字段、查询参数、Source Map、图片和边缘定位通过')
  await right(page.locator('.view--request-detail .address'))
  await page.keyboard.press('Home')
  await page.keyboard.press('Enter')
  assert.equal(await written(), 'http://assets.dev.test/logo.png')
  await right(record)
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowRight')
  await page.getByRole('menu').nth(1).waitFor()
  await page.keyboard.press('ArrowLeft')
  await page.getByRole('menu').nth(1).waitFor({ state: 'detached' })
  await esc()
  await menu.waitFor({ state: 'detached' })
  await right(page.locator('.view--network .summary'))
  await click('清空记录…')
  await button('取消').click()
  assert.equal(await list.count(), 5)
  await right(page.locator('.view--network .summary'))
  await click('清空记录…')
  await button('确认清空').click()
  await page.locator('.request-list').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '只看标记' }).waitFor({ state: 'detached' })
  await right(page.locator('.view--network .component--empty'))
  await click('暂停记录')
  await button('继续记录').waitFor()
  await right(page.locator('.view--network .component--empty'))
  await click('继续记录')
  await button('暂停记录').waitFor()
  console.log('键盘子菜单、清空确认、空白区、暂停继续记录通过')
  assert.deepEqual(errors, [])
  console.log('菜单验收通过')
} catch (error) {
  console.log('界面错误', errors, await page.getByRole('menuitem').allTextContents())
  await shot('error').catch(() => {})
  throw error
} finally {
  await app.close()
  origin.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
}
