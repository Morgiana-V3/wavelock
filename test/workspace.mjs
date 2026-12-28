/** 使用桌面界面配置本机代理，让回环服务、Edge 和浏览器扩展分别验证实际命中结果。 */
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { checkExtension } from './extension.mjs'
import { checkFit } from './interface.mjs'

const host = 'api.wavelock.test'
const hostURL = 'http://' + host

/** 通过标准 HTTP 代理协议访问测试域名。 */
const send = (port, url, body) =>
  new Promise((resolve, reject) => {
    const operation = request(
      {
        host: '127.0.0.1',
        port,
        path: url,
        method: body ? 'POST' : 'GET',
        headers: { host: new URL(url).host, 'content-type': 'application/json' },
        agent: false
      },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => (body += chunk))
        response.on('end', () => resolve({ status: response.statusCode, body }))
        response.on('error', reject)
      }
    )
    operation.on('error', reject)
    operation.end(body)
  })

const checkBrowser = async (port) => {
  const browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    args: ['--proxy-pac-url=http://127.0.0.1:' + port + '/proxy.pac', '--disable-background-networking']
  })
  try {
    const page = await browser.newPage()
    const result = await page.goto(hostURL + '/api/events?origin=edge', { timeout: 9000 })
    assert.equal(result.status(), 200)
    assert.equal((await result.json()).url, '/preview/events?origin=edge')
  } finally {
    await browser.close()
  }
}

/** 退出前后磁盘上都不应出现请求里的敏感内容，正在占用的文件跳过。 */
const findText = async (directory, text) => {
  const files = await readdir(directory, { recursive: true, withFileTypes: true })
  const found = []
  for (const file of files) {
    if (!file.isFile()) continue
    const path = join(file.parentPath, file.name)
    const content = await readFile(path).catch(() => undefined)
    if (content?.includes(text)) found.push(path)
  }
  return found
}

/** 环境、导入、端口冲突、转发、记录、筛选、暂停、导出和扩展共用同一个真实程序。 */
const checkWorkspace = async ({
  main,
  app,
  button,
  shot,
  snapshot,
  hasText,
  resize,
  profile,
  origin,
  extension
}) => {
  const address = new URL(origin).host
  const dialog = main.getByRole('dialog')
  const closed = () => dialog.waitFor({ state: 'detached' })
  const toolbar = main.locator('.view--rule-list .toolbar')
  const importRules = toolbar.getByRole('button', { name: '批量导入', exact: true })
  const items = main.locator('.request-item')
  const payload = main.locator('code.component--payload')
  const profiles = main.getByLabel('切换环境')
  /** 主进程状态变化后界面才会更新，这里轮询快照直到满足条件。 */
  const until = async (test) => {
    const deadline = Date.now() + 6000
    while (!test(await snapshot())) {
      assert(Date.now() < deadline, '等待状态超时：' + test)
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
  }
  const createProfile = async (name) => {
    await profiles.selectOption('create')
    await main.getByLabel('环境名称').fill(name)
    await button('创建并切换').click()
    await closed()
  }

  // 环境与批量导入
  const original = (await snapshot()).activeId
  await createProfile('开发环境')
  const activeId = (await snapshot()).activeId
  assert.notEqual(activeId, original)
  await importRules.click()
  await dialog.getByRole('button', { name: '填写表格', exact: true }).click()
  await main.getByLabel('原地址 1', { exact: true }).fill('bad.test')
  await dialog.getByRole('alert').filter({ hasText: '第 1 行' }).waitFor()
  assert(await button('预览规则').isDisabled())
  await main.getByLabel('原地址 1', { exact: true }).fill('')
  // 模拟两列剪贴板数据，不改动用户的系统剪贴板。
  await main.getByLabel('原地址 1', { exact: true }).evaluate(
    (input, data) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', data)
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    },
    host + '/api/\t' + origin + '/preview/\n' + host + '\t' + address + '\nassets.wavelock.test'
  )
  assert.equal(await main.getByLabel('目标 2', { exact: true }).inputValue(), address)
  await button('用第一个目标补齐空行').click()
  assert.equal(await main.getByLabel('目标 3', { exact: true }).inputValue(), origin + '/preview/')
  await button('预览规则').click()
  await button('确认导入').click()
  await closed()
  assert.equal(await main.locator('.rule-item').count(), 3)

  // 新建模拟响应，代理没有启动时可以一步启动，这里只保存
  await main.locator('.add-btn').click()
  await dialog.getByRole('button', { name: '模拟响应', exact: true }).click()
  await main.getByLabel('原地址', { exact: true }).fill(host + '/api/account')
  await button('服务异常').click()
  await button('保存并启动代理').waitFor()
  await button('保存规则').click()
  await closed()
  assert.equal((await snapshot()).rules.length, 4)
  assert.equal((await snapshot()).proxy.isRunning, false)
  await shot('rules')
  await main.getByLabel('搜索规则').fill('not-present')
  await main.getByRole('img', { name: '没有符合条件的规则' }).waitFor()
  await main.getByLabel('搜索规则').fill('assets.')
  assert.equal(await main.locator('.rule-item').count(), 1)
  await main.getByLabel('搜索规则').fill('')

  // 只预览匹配结果，不发请求
  await toolbar.getByRole('button', { name: '检查网址', exact: true }).click()
  await main.getByLabel('待检查网址').fill(hostURL + '/api/v2/users?id=1')
  await dialog
    .locator('.report')
    .filter({ hasText: origin + '/preview/v2/users' })
    .first()
    .waitFor()
  await main.getByLabel('待检查网址').fill('https://' + host + '/api/account')
  await dialog.getByText(/还没有解密/).waitFor()
  await shot('check')
  await button('完成').click()
  await closed()
  assert.equal((await snapshot()).requests.length, 0)

  // 端口被占用时停在设置里，由用户决定换端口
  await button('代理设置').click()
  await main.getByLabel('代理端口').fill(String(new URL(origin).port))
  await button('保存端口').click()
  await closed()
  await button('启动代理').click()
  await dialog.getByRole('alert').filter({ hasText: '已被占用' }).waitFor()
  assert.equal(await dialog.getAttribute('aria-label'), '代理设置')
  await shot('port-used')
  await button('自动选端口并启动').click()
  await button('停止代理').waitFor()
  if (await dialog.count()) await button('完成').click()
  await closed()
  const { port } = (await snapshot()).proxy
  assert.notEqual(port, Number(new URL(origin).port))

  // 命中结果以回环服务真正收到的内容为准
  const user = await send(port, hostURL + '/users?id=2')
  assert.equal(JSON.parse(user.body).host, host)
  assert.equal(JSON.parse(user.body).url, '/users?id=2')
  assert.equal(JSON.parse((await send(port, hostURL + '/api/users?id=3')).body).url, '/preview/users?id=3')
  assert.equal((await send(port, hostURL + '/api/account')).status, 503)
  await send(port, origin + '/without-rule')
  assert.equal((await snapshot()).requests.length, 3, '默认只记录相关请求')

  // 记录范围
  await button('网络抓取').click()
  await hasText('只记录相关请求')
  await button('记录范围').click()
  await main.getByLabel('记录全部请求').check()
  await button('取消').click()
  await closed()
  assert.equal((await snapshot()).proxy.isRecordingAll, false)
  await button('记录范围').click()
  await main.getByLabel('记录全部请求').check()
  await shot('record-scope')
  await button('完成').click()
  await closed()
  await hasText('记录全部请求')
  await send(port, origin + '/all')
  assert.equal((await snapshot()).requests.length, 4)
  await button('记录范围').click()
  await main.getByLabel('只记录相关请求').check()
  await button('完成').click()
  await closed()

  // 真实浏览器通过 PAC 接入
  await checkBrowser(port)
  await until((state) =>
    state.requests.some((item) => item.url.includes('origin=edge') && item.status === 200)
  )
  await items.filter({ hasText: '/api/events' }).first().click()
  await button('响应').click()
  await payload.filter({ hasText: 'origin=edge' }).waitFor()
  await shot('network')

  // 筛选
  const total = await items.count()
  await button('只看错误').click()
  assert.equal(await items.count(), 1)
  await button('只看错误').click()
  await main.getByLabel('搜索请求').fill('no-such-request')
  await main.getByRole('img', { name: '没有符合条件的请求' }).waitFor()
  await button('重置筛选').click()
  assert.equal(await main.getByLabel('搜索请求').inputValue(), '')
  await main.getByLabel('请求来源').selectOption('managed')
  await main.getByRole('img', { name: '没有符合条件的请求' }).waitFor()
  assert.deepEqual(
    await main
      .getByLabel('请求来源')
      .locator('option')
      .evaluateAll((list) => list.map((item) => item.value)),
    ['all', 'proxy', 'https', 'managed', 'usb', 'phone']
  )
  await main.getByLabel('请求来源').selectOption('all')
  await button('按命中规则筛选').click()
  await button('查看命中 ' + host + '/api/').click()
  await button('清除规则筛选').waitFor()
  assert.equal(await items.count(), 2)
  await button('清除规则筛选').click()
  assert.equal(await items.count(), total)
  await main.keyboard.press('Control+f')
  assert.equal(await main.evaluate(() => document.activeElement.id), 'request-search')

  // 收起侧栏和窄窗口都保留选中请求
  await items.filter({ hasText: '/api/events' }).first().click()
  await button('收起侧栏').click()
  await payload.filter({ hasText: 'origin=edge' }).waitFor()
  await button('展开侧栏').click()
  await resize(820, 560)
  await button('展开侧栏').waitFor()
  await checkFit(main.locator('.request-panel'))
  await checkFit(main.locator('.view--title-bar'))
  await shot('network-small')
  await resize(1366, 768)

  // 用真实响应创建模拟规则
  await button('用响应创建模拟规则').click()
  const json = main.getByLabel(/返回内容/)
  assert.equal(JSON.parse(await json.inputValue()).url, '/preview/events?origin=edge')
  await json.fill('{')
  await button('保存规则').click()
  await dialog.getByRole('alert').waitFor()
  await json.fill('{"title":"模拟数据"}')
  await main.getByLabel(/响应延迟/).fill('75')
  await button('保存规则').click()
  await closed()
  const startedAt = Date.now()
  assert.deepEqual(JSON.parse((await send(port, hostURL + '/api/events')).body), { title: '模拟数据' })
  assert(Date.now() - startedAt >= 65)

  // 暂停只影响记录，规则继续生效
  await button('暂停记录').click()
  await button('继续记录').waitFor()
  const paused = (await snapshot()).requests.length
  assert.equal((await send(port, hostURL + '/api/account')).status, 503)
  assert.equal((await snapshot()).requests.length, paused)
  await button('继续记录').click()
  await button('暂停记录').waitFor()

  // 摘要不含请求头和正文，查询参数随网址保留
  const secret = 'private-' + crypto.randomUUID()
  const reply = await send(port, hostURL + '/login', JSON.stringify({ password: secret }))
  assert.equal(JSON.parse(reply.body).body, JSON.stringify({ password: secret }))
  await items.filter({ hasText: '/login' }).click()
  await button('请求').click()
  await payload.filter({ hasText: secret }).waitFor()
  await button('导出摘要').click()
  const fileName = main.getByLabel('文件名', { exact: true })
  const folder = main.getByLabel('保存位置', { exact: true })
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
  await folder.selectOption('browse')
  await button('选择文件夹').click()
  await main.waitForFunction(() => !document.querySelector('dialog button[type=submit]')?.disabled)
  assert.equal(await fileName.inputValue(), 'export')
  await folder.selectOption('downloads')
  await shot('export')
  await button('保存').click()
  await hasText('已导出请求摘要，未包含请求头和正文。')
  const exportPath = join(profile, 'export.json')
  const raw = await readFile(exportPath, 'utf8')
  await button('导出摘要').click()
  await fileName.fill('export')
  await button('保存').click()
  await hasText('文件已存在，请换个名称。')
  assert.equal(await readFile(exportPath, 'utf8'), raw)
  await button('取消').click()
  await closed()
  assert(!raw.includes(secret))
  assert(JSON.parse(raw).some((row) => row.url === hostURL + '/login' && row.status === 200))
  assert(JSON.parse(raw).every((row) => !Object.keys(row).some((key) => /(body|headers)$/i.test(key))))
  assert.deepEqual(await findText(profile, secret), [], '正文不应明文落盘')

  // 导出规则后导入另一个环境，两个环境互不影响
  await button('代理规则').click()
  await toolbar.getByRole('button', { name: '导出', exact: true }).click()
  await fileName.fill('rules')
  await button('保存').click()
  await hasText('已导出当前环境的规则。')
  const bundle = join(profile, 'rules.txt')
  const text = await readFile(bundle, 'utf8')
  assert.equal(text, (await snapshot()).ruleText)
  await createProfile('测试环境')
  const pac = 'http://127.0.0.1:' + port + '/proxy.pac'
  assert(!(await (await fetch(pac)).text()).includes(host))
  await importRules.click()
  await dialog.getByRole('button', { name: '规则文件', exact: true }).click()
  await main.getByLabel('选择规则文件').setInputFiles(bundle)
  await button('预览规则').click()
  await button('确认导入').click()
  await closed()
  assert.equal((await snapshot()).ruleText.trim(), text.trim())
  assert((await (await fetch(pac)).text()).includes(host))
  const account = main
    .locator('.rule-item')
    .getByRole('switch', { name: '启用 ' + host + '/api/account', exact: true })
  await account.click()
  await until((state) => state.rules.some((item) => item.path === '/api/account' && !item.isEnabled))
  assert.equal((await send(port, hostURL + '/api/account')).status, 200)
  await profiles.selectOption(activeId)
  await until((state) => state.activeId === activeId)
  assert.equal((await send(port, hostURL + '/api/account')).status, 503)

  // 浏览器扩展在规则变化后自动更新
  await main
    .locator('.rule-item')
    .getByRole('button', { name: '删除 ' + hostURL + '/api/events', exact: true })
    .click()
  await button('确认删除').click()
  await closed()
  const syncUrl = 'http://sync.wavelock.test/events'
  await checkExtension({
    path: extension,
    port,
    url: hostURL + '/api/events?origin=extension',
    sync: {
      url: syncUrl,
      add: async () => {
        await main.getByText('扩展已连接', { exact: true }).waitFor()
        await main.locator('.add-btn').click()
        await dialog.getByRole('button', { name: '模拟响应', exact: true }).click()
        await main.getByLabel('原地址', { exact: true }).fill(syncUrl)
        await button('服务异常').click()
        await button('保存规则').click()
        await closed()
        await shot('extension-synced')
      },
      remove: async () => {
        await button('删除 ' + syncUrl).click()
        await button('确认删除').click()
        await closed()
      }
    }
  })
  await until((state) => state.proxy.extension === null)

  // 停止后端口释放，重新启动沿用同一端口
  await button('停止代理').click()
  await button('启动代理').waitFor()
  await assert.rejects(send(port, hostURL + '/again'))
  await button('启动代理').click()
  await button('停止代理').waitFor()
  assert.equal((await snapshot()).proxy.port, port)
  assert.equal((await send(port, hostURL + '/api/account')).status, 503)
  await button('停止代理').click()
  await button('启动代理').waitFor()
  await button('网络抓取').click()
  await button('清空记录').click()
  await main.getByRole('img', { name: '代理还没有启动' }).waitFor()
  await shot('network-empty')
  await button('代理规则').click()
  await profiles.selectOption(original)
  await until((state) => state.activeId === original)
  console.log('环境、导入、端口冲突、转发、记录范围、筛选、暂停、导出和扩展同步通过。')
}
export { checkWorkspace }
