/** 使用桌面界面配置本机代理，让回环服务与 Edge 分别验证实际命中结果。 */
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { checkExtension } from './extension.mjs'

const host = 'api.wavelock.test'
const hostURL = 'http://' + host

/** 通过标准 HTTP 代理协议访问测试域名。 */
const send = (port, url) =>
  new Promise((resolve, reject) => {
    const operation = request(
      { host: '127.0.0.1', port, path: url, headers: { host: new URL(url).host }, agent: false },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => (body += chunk))
        response.on('end', () => resolve({ status: response.statusCode, body }))
        response.on('error', reject)
      }
    )
    operation.on('error', reject)
    operation.end()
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

/** 顶栏、端口冲突、预检、环境、手动代理和已打开的独立窗口共用真实程序状态。 */
const checkWorkspace = async ({ main, app, button, shot, snapshot, hasText, profile, origin, extension }) => {
  const address = new URL(origin).host
  const profiles = main.getByLabel('切换环境')
  const dialog = main.getByRole('dialog')
  const closed = () => dialog.waitFor({ state: 'detached' })
  const choose = async (value) => profiles.selectOption(value)
  const original = (await snapshot()).activeId
  await button('代理规则').click()
  await choose('create')
  await main.getByLabel('环境名称').fill('开发环境')
  await button('创建并切换').click()
  await closed()
  const activeId = (await snapshot()).activeId
  assert.notEqual(activeId, original)
  await button('批量导入').click()
  await button('粘贴已有规则').click()
  await main
    .getByLabel('已有规则', { exact: true })
    .fill('api.test 127.0.0.1:8080\napi.test 127.0.0.1:9000\nbad.test unknown://config')
  await dialog.getByText(/第 2 行/).waitFor()
  await dialog.getByText(/第 3 行/).waitFor()
  assert(await button('预览规则').isDisabled())
  await button('填写表格').click()
  // 模拟两列剪贴板数据，不改动用户的系统剪贴板。
  await main.getByLabel('原地址 1', { exact: true }).evaluate(
    (input, data) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', data)
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    },
    host + '\t' + address + '\n' + host + '/api/\t' + origin + '/preview/\nassets.wavelock.test'
  )
  await button('用第一个目标补齐空行').click()
  assert.equal(await main.getByLabel('目标 2', { exact: true }).inputValue(), origin + '/preview/')
  assert.equal(await main.getByLabel('目标 3', { exact: true }).inputValue(), address)
  await button('预览规则').click()
  await button('确认导入').click()
  await closed()
  assert.equal((await snapshot()).rules.length, 3)
  await button('新建规则').click()
  await dialog.getByRole('button', { name: '模拟响应', exact: true }).click()
  await main.getByLabel('原地址', { exact: true }).fill(host + '/api/account')
  await button('服务异常').click()
  await button('保存并启动代理').waitFor()
  await shot('save-start')
  await button('保存规则').click()
  await closed()
  assert.equal((await snapshot()).proxy.isRunning, false)
  await button('检查网址').click()
  const url = main.getByLabel('待检查网址')
  await url.fill(hostURL + '/api/v2/users?id=1')
  await dialog
    .getByText(origin + '/preview/v2/users?id=1', { exact: true })
    .first()
    .waitFor()
  await url.fill('https://' + host + '/api/account')
  await dialog.getByText(/HTTPS 隧道无法读取路径/).waitFor()
  assert.equal(await dialog.getByText('独立窗口', { exact: true }).count(), 0)
  await url.fill(hostURL + '/api/account')
  await dialog.locator('.report').filter({ hasText: '本机代理' }).locator('summary').first().click()
  await dialog.getByText('精确路径优先于目录', { exact: true }).first().waitFor()
  await shot('check')
  assert.equal((await snapshot()).requests.length, 0)
  await button('完成').click()
  await button('代理设置').click()
  await main.getByLabel('代理端口').fill(String(new URL(origin).port))
  await button('保存端口').click()
  assert.equal((await snapshot()).proxy.isRunning, false)
  await button('启动代理').click()
  await main.getByRole('alert').filter({ hasText: '已被占用' }).waitFor()
  assert.equal(await dialog.getAttribute('aria-label'), '代理设置')
  await main.getByLabel('代理端口').fill('99999')
  const startFromSettings = dialog.getByRole('button', { name: '启动代理', exact: true })
  assert(await startFromSettings.isDisabled())
  await main.getByLabel('代理端口').fill(String(new URL(origin).port))
  await startFromSettings.click()
  await dialog.getByRole('alert').filter({ hasText: '已被占用' }).waitFor()
  await button('自动选端口并启动').click()
  await button('停止代理').waitFor()
  const state = await snapshot()
  const { port } = state.proxy
  assert(state.proxy.isRunning)
  assert.notEqual(port, Number(new URL(origin).port))
  assert.equal(state.proxy.isRecordingAll, false)
  await shot('proxy-active')
  const user = await send(port, hostURL + '/users?id=2')
  assert.equal(user.status, 200)
  assert.equal(JSON.parse(user.body).host, host)
  assert.equal(JSON.parse(user.body).url, '/users?id=2')
  assert.equal(JSON.parse((await send(port, hostURL + '/api/users?id=3')).body).url, '/preview/users?id=3')
  assert.equal((await send(port, hostURL + '/api/account')).status, 503)
  await send(port, origin + '/without-rule')
  assert.equal((await snapshot()).requests.length, 3)
  await button('网络请求').click()
  await button('记录范围').click()
  await main.getByLabel('记录通过代理的全部请求').check()
  await button('取消').click()
  assert.equal((await snapshot()).proxy.isRecordingAll, false)
  await button('记录范围').click()
  await main.getByLabel('记录通过代理的全部请求').check()
  await button('完成').click()
  await main.waitForFunction(async () => (await window.wavelock.snapshot()).data.proxy.isRecordingAll)
  await send(port, origin + '/all')
  assert.equal((await snapshot()).requests.length, 4)
  await button('记录范围').click()
  await main.getByLabel('只记录命中规则的请求').check()
  await button('完成').click()
  await main.waitForFunction(async () => !(await window.wavelock.snapshot()).data.proxy.isRecordingAll)
  await checkBrowser(port)
  await button('网络请求').click()
  await main.getByLabel('请求来源').selectOption('proxy')
  await hasText(host + '/api/events')
  await main.getByText(host + '/api/events', { exact: true }).click()
  await button('响应').click()
  await main.locator('code.component--payload').filter({ hasText: 'origin=edge' }).waitFor()
  await shot('proxy-network')
  await main.getByLabel('请求来源').selectOption('all')
  await button('代理规则').click()
  assert.equal(await main.getByText(/命中 2 次/).count(), 0)
  assert.equal(await button('暂停记录').count(), 0)
  await shot('profile')
  await button('网络请求').click()
  await button('按命中规则筛选').click()
  await shot('hits')
  await button('查看命中 ' + host + '/api/').click()
  await button('清除规则筛选').waitFor()
  assert.equal(await main.locator('.request-item').count(), 2)
  await button('清除规则筛选').click()
  assert((await main.locator('.request-item').count()) > 2)
  await button('代理规则').click()
  await main.getByLabel('搜索规则').fill('not-present')
  await main.getByRole('img', { name: '没有符合条件的规则' }).waitFor()
  await shot('empty-search')
  await main.getByLabel('搜索规则').fill('assets.')
  assert.equal(await main.getByRole('switch', { name: /^启用 / }).count(), 1)
  await main.getByLabel('搜索规则').fill('')
  const bundle = join(profile, 'rules.json')
  await button('导出').click()
  await main.getByLabel('文件名', { exact: true }).fill('开发环境')
  await shot('export-rules')
  await main.getByLabel('文件名', { exact: true }).fill('rules')
  await button('保存').click()
  await hasText('已导出当前环境的规则。')
  const exported = JSON.parse(await readFile(bundle, 'utf8'))
  assert.equal(exported.format, 'WAVELOCK/1')
  assert.equal(exported.rules.length, 4)
  assert(!JSON.stringify(exported).includes('origin=edge'))
  await choose('create')
  await main.getByLabel('环境名称').fill('测试环境')
  await button('创建并切换').click()
  await closed()
  assert.equal((await snapshot()).rules.length, 0)
  const pac = 'http://127.0.0.1:' + port + '/proxy.pac'
  assert(!(await (await fetch(pac)).text()).includes(host))
  await button('批量导入').click()
  await button('规则文件').click()
  await shot('file-import')
  const dropFile = (name) =>
    dialog.locator('.drop-area').evaluate(
      (element, { name, content }) => {
        const dataTransfer = new DataTransfer()
        dataTransfer.items.add(new File([content], name, { type: 'application/json' }))
        element.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
      },
      { name, content: JSON.stringify(exported) }
    )
  await dropFile('rules.txt')
  await dialog.getByRole('alert').filter({ hasText: '请选择一个 JSON 文件' }).waitFor()
  assert(await button('预览规则').isDisabled())
  await dropFile('dropped.json')
  await dialog.getByText('dropped.json', { exact: true }).waitFor()
  assert(await button('预览规则').isEnabled())
  await main.getByLabel('选择规则文件').setInputFiles(bundle)
  await button('预览规则').click()
  await button('确认导入').click()
  await closed()
  assert.notEqual((await snapshot()).rules[0].id, exported.rules[0].id)
  assert((await (await fetch(pac)).text()).includes(host))
  await main.getByRole('switch', { name: '启用 ' + host + '/api/account', exact: true }).click()
  await main
    .getByRole('switch', { name: '启用 ' + host + '/api/account', exact: true, checked: false })
    .waitFor()
  assert.equal((await send(port, hostURL + '/api/account')).status, 200)
  await choose(activeId)
  await main
    .getByRole('switch', { name: '启用 ' + host + '/api/account', exact: true, checked: true })
    .waitFor()
  assert.equal((await send(port, hostURL + '/api/account')).status, 503)
  const syncUrl = 'http://sync.wavelock.test/events'
  await checkExtension({
    path: extension,
    port,
    url: hostURL + '/api/events?origin=extension',
    sync: {
      url: syncUrl,
      add: async () => {
        await main.getByText('扩展已连接', { exact: true }).waitFor()
        await button('新建规则').click()
        await dialog.getByRole('button', { name: '模拟响应', exact: true }).click()
        await main.getByLabel('原地址', { exact: true }).fill(syncUrl)
        await button('服务异常').click()
        await button('保存规则').click()
        await closed()
        await shot('rules-synced')
      },
      remove: async () => {
        await button('删除 ' + syncUrl).click()
        await button('确认删除').click()
        await closed()
      }
    }
  })
  await main.waitForFunction(async () => (await window.wavelock.snapshot()).data.proxy.extension === null)
  await button('停止代理').click()
  await button('启动代理').waitFor()
  await assert.rejects(send(port, hostURL + '/again'))
  await button('网络请求').click()
  await button('清空记录').click()
  await main.getByRole('img', { name: '还没有接入调试目标' }).waitFor()

  // 在隔离页面里验证真实 HTTPS 地址的路径规则和新增跨域规则，不安装根证书。
  const addForward = async (source, destination) => {
    await button('新建规则').click()
    await dialog.getByRole('button', { name: 'URL 转发', exact: true }).click()
    await main.getByLabel('原地址', { exact: true }).fill(source)
    await main.getByLabel('目标网址', { exact: true }).fill(destination)
    await button('保存规则').click()
    await closed()
  }
  await button('代理规则').click()
  const home = 'https://page.wavelock.test'
  await addForward(home, origin)
  await button('网络请求').click()
  await button('独立窗口').click()
  await main.getByLabel('目标网址', { exact: true }).fill(home)
  const window = app.waitForEvent('window', { timeout: 10000 })
  await button('打开窗口').click()
  const page = await window
  page.setDefaultTimeout(6000)
  await hasText('隔离验证', page)
  assert.equal(page.url(), home + '/')
  const account = await page.evaluate(async () => await (await fetch('/account?from=desktop')).json())
  assert.equal(account.url, '/account?from=desktop')
  const secondary = 'https://other.wavelock.test/v2/'
  await button('代理规则').click()
  await addForward(secondary, origin + '/live/')
  const test = await page.evaluate(async (url) => await (await fetch(url)).json(), secondary + 'events?id=9')
  assert.equal(test.url, '/live/events?id=9')
  await button('网络请求').click()
  await hasText('other.wavelock.test/v2/events')
  await main.getByText('other.wavelock.test/v2/events', { exact: true }).click()
  await button('响应').click()
  await main.locator('code.component--payload').filter({ hasText: 'live/events' }).waitFor()
  await shot('https')
  const mockUrl = 'https://api.wavelock.test/api/account'
  const mock = await page.evaluate(async (target) => {
    const result = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"id":3}'
    })
    return { status: result.status, body: await result.json() }
  }, mockUrl)
  assert.equal(mock.status, 503)
  assert.equal(mock.body.message, '服务暂时不可用')
  await button('代理规则').click()
  await main
    .locator('.condition')
    .filter({ hasText: host + '/api/account' })
    .click()
  await button('保存并启动代理').click()
  await closed()
  await button('停止代理').waitFor()
  const running = await snapshot()
  assert(running.target && running.proxy.isRunning)
  assert.equal((await send(running.proxy.port, hostURL + '/api/account')).status, 503)
  assert.equal(await button('独立窗口').count(), 0)
  assert.equal(await button('暂停记录').count(), 0)
  assert(!(await main.locator('.view--title-bar').innerText()).includes(home))
  await shot('rules-while-debugging')
  await button('网络请求').click()
  await button('暂停记录').click()
  await button('继续记录').waitFor()
  const before = (await snapshot()).requests
  await button('代理规则').click()
  assert.equal(await button('继续记录').count(), 0)
  assert.equal((await send(running.proxy.port, hostURL + '/api/account')).status, 503)
  assert.equal((await snapshot()).requests.length, before.length)
  await button('网络请求').click()
  await button('继续记录').click()
  await button('独立窗口').click()
  await button('结束独立调试').click()
  await button('确认结束').click()
  await closed()
  const after = await snapshot()
  assert.equal(after.target, null)
  assert(after.proxy.isRunning)
  assert.deepEqual(
    after.requests.map((item) => item.id),
    before.filter((item) => item.source === 'proxy').map((item) => item.id)
  )
  assert(after.requests.length > 0)
  assert.equal((await send(after.proxy.port, hostURL + '/api/account')).status, 503)
  await button('清空记录').click()
  await button('代理规则').click()
  await button('停止代理').click()
  await button('启动代理').waitFor()
  assert.equal((await snapshot()).requests.length, 0)
  await button('接入方式').click()
  await main.getByLabel('代理端口').fill(String(running.proxy.port))
  await startFromSettings.click()
  await closed()
  assert((await snapshot()).proxy.isRunning)
  assert.equal((await send(running.proxy.port, hostURL + '/api/account')).status, 503)
  await button('停止代理').click()
  await button('启动代理').waitFor()
  await button('网络请求').click()
  await button('清空记录').click()
  await main.getByRole('img', { name: '还没有接入调试目标' }).waitFor()
  await button('代理规则').click()
  assert.equal((await snapshot()).requests.length, 0)
  console.log('双页面隔离通过。暂停不影响规则，结束独立调试保留代理和代理记录。')
}
export { checkWorkspace }
