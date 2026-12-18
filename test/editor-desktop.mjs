/** 通过真实的 Electron 编辑器、列表、表单和两个回环 HTTP 服务验证规则同步。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, get } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const packaged = process.argv.includes('--packaged')
const profile = await mkdtemp(join(tmpdir(), 'wavelock-editor-'))
const previous = join(profile, 'profiles-v2.json')
const file = join(profile, 'profiles-v3.json')
const output = resolve('.artifact/desktop')
const primary = randomUUID()
const other = randomUUID()
const listener = async (text) => {
  const server = createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'text/plain' }).end(text))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}
const original = await listener('original')
const preview = await listener('preview')
const site = '127.0.0.1:' + original.address().port
const target = '127.0.0.1:' + preview.address().port
const rules = Array.from({ length: 14 }, (_, index) => ({
  id: randomUUID(),
  site: index === 0 ? site : 'assets' + index + '.dev.test',
  method: '*',
  path: '/*',
  isEnabled: index === 0,
  action:
    index === 0
      ? { kind: 'host', address: target, localHttp: true, exclude: '/keep/' }
      : { kind: 'host', address: '192.0.2.' + index, via: '127.0.0.1:7890' }
}))
const data = {
  recent: [],
  activeId: primary,
  port: 8899,
  isRecordingAll: false,
  profiles: [
    { id: primary, name: '开发环境', rules },
    { id: other, name: '空白环境', rules: [] }
  ]
}
const send = async (port, path = '/home') =>
  new Promise((resolve, reject) => {
    const request = get(
      { hostname: '127.0.0.1', port, path: 'http://' + site + path, headers: { host: site }, agent: false },
      (response) => {
        let result = ''
        response.on('data', (chunk) => (result += chunk))
        response.on('end', () => resolve(result))
        response.on('error', reject)
      }
    )
    request.setTimeout(5000, () => request.destroy(new Error('本机代理未响应')))
    request.on('error', reject)
  })

const exercise = async (restart = false) => {
  const args = ['--user-data-dir=' + profile, '--disable-backgrounding-occluded-windows']
  if (!packaged) args.push('.')
  const executablePath = packaged
    ? resolve('release/WAVELOCK-' + require('../package.json').version + '/WAVELOCK.exe')
    : require('electron')
  const app = await electron.launch({ args, executablePath, timeout: 18000 })
  const errors = []
  const main = await app.firstWindow({ timeout: 12000 })
  main.on('pageerror', (error) => errors.push(error.message))
  main.setDefaultTimeout(5500)
  const button = (name) => main.getByRole('button', { name, exact: true })
  const rows = main.locator('.rule-item')
  const cm = main.getByRole('textbox', { name: '规则文本' })
  const line = (number) => cm.locator('.cm-line').nth(number - 1)
  const press = (key) => main.keyboard.press(key)
  const input = (value) => main.keyboard.insertText(value)
  const snapshot = () => main.evaluate(async () => (await window.wavelock.snapshot()).data)
  const checkSwitch = async (index, checked) =>
    rows.nth(index).getByRole('switch', { checked, disabled: false }).waitFor()
  const shot = async (name) => {
    await main.mouse.move(4, 5)
    await main.evaluate(() => document.fonts.ready)
    await main.screenshot({
      path: join(output, name + '.png'),
      scale: 'css',
      animations: 'disabled',
      timeout: 14000
    })
  }
  const replace = async (value) => {
    await cm.focus()
    await press('Control+a')
    await input(value)
  }
  try {
    await cm.waitFor()
    await rows.first().waitFor()
    if (process.argv.includes('--engine-only')) {
      await button('代理设置').click()
      await button('自动选端口并启动').click()
      await button('停止代理').waitFor()
      const port = (await snapshot()).proxy.port
      assert.equal(await send(port), 'preview')
      assert.equal(await send(port, '/keep/demo.js'), 'original')
      await rows.first().getByRole('switch').click()
      await checkSwitch(0, false)
      assert.equal(await send(port), 'original')
      const source = site + ' statusCode://200 resType://json resBody://({"ok":true})'
      await replace(source)
      await press('Control+s')
      await main.waitForFunction(
        async (text) => (await window.wavelock.snapshot()).data.ruleText === text,
        source
      )
      assert.equal(await send(port), '{"ok":true}')
      const mapping = site + ' ' + target
      await replace(mapping)
      await press('Control+s')
      await main.waitForFunction(
        async (text) => (await window.wavelock.snapshot()).data.ruleText === text,
        mapping
      )
      assert.equal(await send(port), 'preview')
      await new Promise((resolve) => preview.close(resolve))
      const failure = await send(port)
      assert.match(failure, /WAVELOCK.*拒绝连接/)
      assert.doesNotMatch(failure, /whistle|TCPConnectWrap|node:/i)
      await button('停止代理').click()
      await button('启动代理').waitFor()
      assert.deepEqual(errors, [])
      console.log('已验证开发版代理、路径排除、规则开关、模拟响应、连接失败提示与停止代理。')
      return
    }
    if (process.argv.includes('--summary-only')) {
      const source = [
        'app.test/ 127.0.0.1:8002 enable://proxyHost excludeFilter://*/shared/*',
        'wss://app.test wss://127.0.0.1:8002 enable://proxyHost',
        'api.test 192.0.2.14 proxy://127.0.0.1:7890 enable://proxyHost',
        'api.test/data/ http://127.0.0.1:8081/api/ resDelay://200 includeFilter://m:GET',
        '# 127.0.0.1:8080 other.test assets.test',
        'mock.test statusCode://200 resType://json resBody://({"ok":1}) resDelay://100',
        '* proxy://127.0.0.1:8888 lineProps://proxyHostOnly excludeFilter://localhost',
        'cdn.test resHeaders://(x-env=dev)'
      ].join('\n')
      await replace(source)
      await press('Control+s')
      await main.waitForFunction(() => document.querySelectorAll('.rule-item').length === 8)
      await checkSwitch(0, true)
      const result = (index) => rows.nth(index).locator('.result')
      assert.deepEqual(await rows.locator('.result .value').allTextContents(), [
        '127.0.0.1:8002',
        'wss://127.0.0.1:8002',
        '192.0.2.14',
        'http://127.0.0.1:8081/api/',
        '127.0.0.1:8080',
        'JSON 200',
        'proxy://127.0.0.1:8888',
        '响应头'
      ])
      assert.deepEqual(
        await rows.evaluateAll((items) => items.map((item) => item.querySelectorAll('.option-btn').length)),
        [2, 1, 1, 2, 0, 1, 2, 0]
      )
      await button('仅列表').click()
      await main.mouse.move(4, 5)
      await main
        .locator('.view--rule-list .table')
        .screenshot({ path: join(output, 'rule-summary.png'), scale: 'css', animations: 'disabled' })
      const filter = result(0).getByRole('button', { name: '编辑过滤条件' })
      await result(2).getByRole('button', { name: '编辑代理选项' }).hover()
      const proxyTip = main.getByRole('tooltip').filter({ hasText: 'proxy://127.0.0.1:7890' })
      await proxyTip.waitFor()
      assert.match(await proxyTip.textContent(), /enable:\/\/proxyHost/)
      await result(0).getByRole('button', { name: '编辑代理选项' }).hover()
      await main.getByRole('tooltip').filter({ hasText: 'enable://proxyHost' }).waitFor()
      await filter.hover()
      await main.getByRole('tooltip').filter({ hasText: 'excludeFilter://*/shared/*' }).waitFor()
      await main
        .locator('.view--rule-list .table')
        .screenshot({ path: join(output, 'rule-options.png'), scale: 'css', animations: 'disabled' })
      await filter.click()
      const modal = main.getByRole('dialog', { name: '编辑规则' })
      await modal.waitFor()
      assert.deepEqual(await modal.locator('.field .label').allTextContents(), [
        '匹配地址',
        '目标地址',
        '代理选项',
        '排除路径'
      ])
      assert.equal(await modal.getByLabel('目标地址').inputValue(), '127.0.0.1:8002')
      assert.equal(await modal.getByLabel('排除路径').inputValue(), 'excludeFilter://*/shared/*')
      await press('Escape')
      await modal.waitFor({ state: 'detached' })
      await main.locator('#rule-search').fill('shared')
      assert.equal(await rows.count(), 1)
      await main.locator('#rule-search').clear()
      assert.equal((await snapshot()).ruleText, source)
      assert.deepEqual(errors, [])
      console.log('已验证目标、图标分组、过滤条件气泡、编辑入口与原文搜索。')
      return
    }
    if (process.argv.includes('--typing-only')) {
      const editor = main.locator('.view--rule-editor')
      const focused = (item) => item.evaluate((node) => node === document.activeElement)
      const style = (item) =>
        item.evaluate((node) => {
          const { boxShadow, borderColor, backgroundColor, outlineStyle } = getComputedStyle(node)
          return { boxShadow, borderColor, backgroundColor, outlineStyle }
        })
      const resting = await style(editor)
      await replace('app.test')
      await press('Tab')
      assert(await focused(cm))
      await input('127.0.0.1:8080')
      const first = 'app.test    127.0.0.1:8080'
      assert.equal(await line(1).textContent(), first)
      await press('Enter')
      await input('api.test 127.0.0.1:8081')
      await press('Control+a')
      await press('Tab')
      assert.equal(await line(1).textContent(), '    ' + first)
      assert.equal(await line(2).textContent(), '    api.test 127.0.0.1:8081')
      await press('Shift+Tab')
      assert.equal(await line(1).textContent(), first)
      assert.equal(await line(2).textContent(), 'api.test 127.0.0.1:8081')
      await press('Control+z')
      assert.equal(await line(1).textContent(), '    ' + first)
      await press('Control+Shift+z')
      assert.equal(await line(1).textContent(), first)
      await press('Control+s')
      await main.waitForFunction(() => document.querySelectorAll('.rule-item').length === 2)
      assert.deepEqual(await style(editor), resting)
      assert.equal((await style(cm)).outlineStyle, 'none')
      assert.equal(await cm.locator('.cm-activeLine').count(), 0)
      assert.equal((await snapshot()).ruleText, first + '\napi.test 127.0.0.1:8081')
      await press('ArrowRight')
      await line(1).locator('.rule-pattern').waitFor()
      await shot('rule-tab')
      const search = main.locator('#rule-search')
      const normal = await style(search.locator('..'))
      await press('Control+f')
      await press('Tab')
      await press('Shift+Tab')
      assert(await focused(search))
      assert.deepEqual(await style(search.locator('..')), normal)
      const help = button('规则文本用法')
      await help.click()
      const guide = main.getByRole('dialog', { name: '规则速查' })
      await guide.waitFor()
      const samples = await guide.locator('code').allTextContents()
      assert.equal(samples.length, 6)
      const preview = await main.evaluate((text) => window.wavelock.preview(text), samples.join('\n'))
      assert(preview.success)
      assert.deepEqual(
        preview.data.map((rule) => rule.row.raw),
        samples
      )
      await shot('rule-help')
      // 仅检查按钮交给剪贴板的内容，不覆盖系统剪贴板。
      await main.evaluate(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          value: async (text) => {
            window.copiedRule = text
          }
        })
      })
      await button('复制排除路径示例').click()
      assert.equal(await main.evaluate(() => window.copiedRule), samples[2])
      await press('Tab')
      assert(await focused(button('复制排除路径示例')))
      await press('Escape')
      await guide.waitFor({ state: 'detached' })
      assert.equal((await snapshot()).ruleText, first + '\napi.test 127.0.0.1:8081')
      await button('批量导入').click()
      const field = main.getByLabel('已有规则', { exact: true })
      const unfocused = await style(field)
      await field.fill('app.test')
      await press('Tab')
      assert(await focused(field))
      assert.equal(await field.inputValue(), 'app.test    ')
      assert.deepEqual(await style(field), unfocused)
      await press('Shift+Tab')
      assert.equal(await field.inputValue(), 'app.test')
      await field.fill('app.test\napi.test')
      await press('Control+a')
      await press('Tab')
      assert.equal(await field.inputValue(), '    app.test\n    api.test')
      await press('Shift+Tab')
      assert.equal(await field.inputValue(), 'app.test\napi.test')
      await press('Escape')
      await field.waitFor({ state: 'detached' })
      await button('网络请求').click()
      const filter = main.locator('#request-search')
      const look = await style(filter.locator('..'))
      await filter.focus()
      await press('Tab')
      assert(await focused(filter))
      assert.deepEqual(await style(filter.locator('..')), look)
      assert.deepEqual(errors, [])
      console.log('已验证规则速查、Tab 缩进和撤销、搜索与弹窗焦点、输入框外观。')
      return
    }
    if (process.argv.includes('--native-only')) {
      const native = [
        '## 本地调试',
        '',
        '  127.0.0.1:7777    app.test   api.test   enable://proxyHost  # 开发',
        'app.test resHeaders://(x-type=sample)  includeFilter://m:GET',
        '# app.test statusCode://203 resBody://(intercepted)',
        'line`',
        '  app.test',
        '  resDelay://100',
        '`',
        ''
      ].join('\n')
      await replace(native)
      await press('Control+s')
      await main.waitForFunction(() => document.querySelectorAll('.rule-item').length === 4)
      await line(3).locator('.rule-target').waitFor()
      assert.equal(await line(3).locator('.rule-target').textContent(), '127.0.0.1:7777')
      assert.deepEqual(await line(3).locator('.rule-pattern').allTextContents(), ['app.test', 'api.test'])
      assert.equal(await line(3).locator('.rule-directive').textContent(), 'enable://')
      assert.equal(await line(3).locator('.is-comment').textContent(), '# 开发')
      assert.equal(await line(4).locator('.rule-modifier').textContent(), 'includeFilter://m:GET')
      assert.equal(await line(5).locator('span').count(), 0)
      assert.equal(await line(7).locator('.rule-pattern').textContent(), 'app.test')
      const colors = await cm
        .locator('.rule-pattern, .rule-target, .rule-directive, .rule-modifier, .is-comment')
        .evaluateAll((items) => items.map((item) => getComputedStyle(item).color))
      assert.equal(new Set(colors).size, 5)
      await rows.first().getByRole('button', { name: '编辑', exact: true }).click()
      const modal = main.getByRole('dialog', { name: '编辑规则' })
      await modal.waitFor()
      const input = modal.locator('input').first()
      assert.equal(await input.inputValue(), '127.0.0.1:7777')
      await input.fill('127.0.0.1:8080')
      const after = native.replace('7777', '8080')
      await shot('rules-terms')
      await button('保存规则').click()
      await modal.waitFor({ state: 'detached' })
      assert.equal((await snapshot()).ruleText, after)
      await rows.nth(3).getByRole('switch').click()
      await checkSwitch(3, false)
      assert((await snapshot()).ruleText.includes('# line`\n  # app.test\n  # resDelay://100\n# `'))
      assert.equal(await line(7).locator('.rule-pattern').count(), 0)
      await rows.nth(3).getByRole('switch').click()
      await checkSwitch(3, true)
      assert.equal(await line(7).locator('.rule-pattern').textContent(), 'app.test')
      assert.equal((await snapshot()).ruleText, after)
      await button('批量导入').click()
      const extra = '# 备注\napp.test 127.0.0.1:8888\napp.test 127.0.0.1:9999\n'
      await main.getByLabel('已有规则', { exact: true }).fill(extra)
      await button('预览规则').click()
      await button('确认导入').click()
      await main.getByRole('dialog').waitFor({ state: 'detached' })
      assert.equal((await snapshot()).ruleText, extra + after)
      await button('批量导入').click()
      await button('规则文件').click()
      const fileText = [
        'demo.test statusCode://201',
        'shop.test 192.0.2.14 proxy://127.0.0.1:7890 lineProps://proxyHostOnly',
        'shop.test/api/ http://localhost:8080/dev/ excludeFilter://*/shared/*',
        ''
      ].join('\n')
      await main
        .locator('input[type=file]')
        .setInputFiles({ name: 'rules.txt', mimeType: 'text/plain', buffer: Buffer.from(fileText) })
      await button('预览规则').click()
      await button('确认导入').click()
      await main.getByRole('dialog').waitFor({ state: 'detached' })
      assert.equal((await snapshot()).ruleText, fileText + extra + after)
      assert.deepEqual(await line(2).locator('.rule-target').allTextContents(), [
        '192.0.2.14',
        '127.0.0.1:7890'
      ])
      assert.equal(await line(2).locator('.rule-modifier').textContent(), 'lineProps://proxyHostOnly')
      assert.equal(await line(3).locator('.rule-target').textContent(), 'http://localhost:8080/dev/')
      assert.equal(await line(3).locator('.rule-modifier').textContent(), 'excludeFilter://*/shared/*')
      await main
        .locator('.view--rule-editor')
        .screenshot({ path: join(output, 'rule-highlight.png'), scale: 'css' })
      await shot('rules-native')
      assert.deepEqual(errors, [])
      console.log('已验证单行多模式的编辑、整块注释、同域重复导入和 .txt 文件原文。')
      return
    }
    if (restart) {
      assert.equal(await rows.count(), 2)
      assert.equal(await line(1).textContent(), '## 开发环境')
      await checkSwitch(0, true)
      await checkSwitch(1, false)
      assert.equal((await snapshot()).rules[0].action.kind, 'mock')
      assert.deepEqual(errors, [])
      console.log('已验证重启还原文本、行尾备注和启停状态。')
      return
    }
    assert.deepEqual(
      (await snapshot()).rules.map((rule) => [rule.site, rule.isEnabled]),
      rules.map((rule) => [rule.site, rule.isEnabled])
    )
    assert.equal(await rows.count(), 14)
    assert.equal(await line(1).textContent(), site + ' ' + target + ' excludeFilter://*/keep/*')
    assert.match(await line(2).textContent(), /proxy:\/\/127\.0\.0\.1:7890 enable:\/\/proxyHost/)
    await shot('rules-list')
    assert.equal(await cm.locator('.is-comment').count(), 13)
    assert(await rows.evaluateAll((nodes) => nodes.every((row) => row.offsetHeight <= 35)))
    const win = await app.browserWindow(main)
    for (const [width, height] of [
      [1380, 880],
      [1366, 768],
      [820, 560]
    ]) {
      await win.evaluate((win, size) => win.setContentSize(...size), [width, height])
      await main.waitForFunction(
        ([w, h]) => Math.abs(innerWidth - w) <= 1 && Math.abs(innerHeight - h) <= 1,
        [width, height]
      )
      await main.waitForFunction(
        () =>
          document.querySelector('.view--rule-list').scrollWidth <=
          document.querySelector('.view--rule-list').clientWidth + 1
      )
      await main.waitForFunction(() => {
        const page = document.querySelector('.view--rule-list')
        const table = page.querySelector('.table')
        const editor = page.querySelector('.cm-scroller')
        const line = parseFloat(getComputedStyle(editor).lineHeight)
        return (
          page.scrollHeight > page.clientHeight &&
          table.scrollHeight <= table.clientHeight + 1 &&
          editor.scrollHeight <= editor.clientHeight + 1 &&
          Math.abs(editor.clientHeight - line * 14) <= 1
        )
      })
    }
    await win.evaluate((win) => win.setContentSize(1366, 768))
    await win.dispose()
    await button('仅看已启用规则').click()
    assert.equal(await rows.count(), 1)
    await button('仅看已启用规则').click()
    await button('仅文本').click()
    assert.equal(await rows.count(), 0)
    await press('Control+f')
    await main.locator('#rule-search').fill('assets12')
    assert.equal(await rows.count(), 1)
    await main.locator('#rule-search').clear()
    const page = main.locator('.view--rule-list')
    const scroller = main.locator('.view--rule-editor .cm-scroller')
    const checkLines = async (count) => {
      await main.waitForFunction((count) => {
        const node = document.querySelector('.view--rule-editor .cm-scroller')
        return (
          Math.abs(node.clientHeight - parseFloat(getComputedStyle(node).lineHeight) * count) <= 1 &&
          node.scrollHeight <= node.clientHeight + 1
        )
      }, count)
    }
    await scroller.hover()
    await main.mouse.wheel(0, 180)
    await main.waitForFunction(() => document.querySelector('.view--rule-list').scrollTop > 0)
    assert.equal(await scroller.evaluate((el) => el.scrollTop), 0)
    await page.evaluate((el) => el.scrollTo(0, 0))
    await main.getByLabel('切换环境').selectOption(other)
    await main.getByRole('img', { name: '暂无代理规则' }).waitFor()
    await checkLines(3)
    await cm.focus()
    await input('## 第一行')
    await checkLines(3)
    for (let i = 0; i < 4; i++) await press('Enter')
    await checkLines(5)
    await press('Control+a')
    await press('Backspace')
    await checkLines(3)
    await main.getByLabel('切换环境').selectOption(primary)
    await checkLines(14)
    console.log('已验证编辑框至少 3 行、随文本增减高度，编辑区与列表共用页面滚动。')
    if (process.argv.includes('--layout-only')) {
      assert.deepEqual(errors, [])
      return
    }
    await button('代理设置').click()
    await button('自动选端口并启动').click()
    await button('停止代理').waitFor()
    const port = (await snapshot()).proxy.port
    assert.equal(await send(port), 'preview')
    assert.equal(await send(port, '/keep/a'), 'original')
    await cm.focus()
    await press('Control+Home')
    await input('#')
    await checkSwitch(0, false)
    assert.equal(await send(port), 'original')
    await press('Control+/')
    await checkSwitch(0, true)
    assert.equal(await send(port), 'preview')
    await press('Control+a')
    await press('Control+/')
    await checkSwitch(0, false)
    assert.equal((await snapshot()).rules.filter((x) => x.isEnabled).length, 0)
    await press('Control+/')
    await checkSwitch(13, true)
    assert.equal((await snapshot()).rules.filter((x) => x.isEnabled).length, 14)
    await press('Control+z')
    await checkSwitch(13, false)
    await press('Control+z')
    await checkSwitch(0, true)
    assert.deepEqual(
      (await snapshot()).rules.map((rule) => [rule.site, rule.isEnabled]),
      rules.map((rule) => [rule.site, rule.isEnabled])
    )
    console.log('已验证 14 条规则的多行注释、撤销和回环服务的真实请求去向。')

    await button('仅列表').click()
    await rows.first().getByRole('switch').click()
    await checkSwitch(0, false)
    await button('上下分栏').click()
    assert((await line(1).textContent()).startsWith('#'))
    await rows.first().getByRole('switch').click()
    await checkSwitch(0, true)
    assert(!(await line(1).textContent()).startsWith('#'))
    const value =
      '## 开发环境\n' +
      site +
      ' statusCode://200 resType://json resBody://({"v":42})  # 本地\n\n# api.dev.test enable://capture'
    await replace(value)
    await press('Control+s')
    await checkSwitch(1, false)
    assert.equal(await rows.count(), 2)
    assert.equal(await send(port), '{"v":42}')
    assert.equal(JSON.parse(await readFile(file, 'utf8')).profiles[0].ruleText, value)
    assert.equal(await readFile(previous, 'utf8'), JSON.stringify(data))
    await main.getByLabel('切换环境').selectOption(other)
    await main.getByRole('img', { name: '暂无代理规则' }).waitFor()
    await main.getByLabel('切换环境').selectOption(primary)
    await checkSwitch(0, true)
    await button('检查网址').click()
    await main.getByLabel('待检查网址').fill('http://' + site + '/api')
    await main.locator('.report').filter({ hasText: 'statusCode://200' }).waitFor()
    await button('完成').click()
    await cm.focus()
    await press('Control+a')
    await press('Backspace')
    await button('确认清空').waitFor()
    assert.equal((await snapshot()).rules.length, 2)
    await button('还原').click()
    await rows.nth(1).getByRole('button', { name: '编辑', exact: true }).click()
    await button('忽略请求').click()
    await button('保存规则').click()
    await main.getByRole('dialog').waitFor({ state: 'detached' })
    await line(4).filter({ hasText: 'enable://hide' }).waitFor()
    assert.equal(await line(4).textContent(), '# api.dev.test enable://hide')
    await shot('rules-synced')
    assert.match(await line(2).textContent(), /# 本地/)
    await button('停止代理').click()
    await button('启动代理').waitFor()
    assert.deepEqual(errors, [])
    console.log('已验证列表反写、草稿还原、切换环境、表单修改和清空保护。')
  } catch (error) {
    console.error(errors)
    await shot('editor-error').catch(() => undefined)
    throw error
  } finally {
    await app.close()
  }
}
try {
  await mkdir(output, { recursive: true })
  await writeFile(previous, JSON.stringify(data))
  await exercise()
  if (
    !process.argv.some((arg) =>
      ['--engine-only', '--layout-only', '--native-only', '--typing-only', '--summary-only'].includes(arg)
    )
  )
    await exercise(true)
} finally {
  original.close()
  preview.close()
  await rm(profile, { recursive: true, force: true })
}
