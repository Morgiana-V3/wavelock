/** 只在临时构建副本里将证书库替换成 Windows 内存库。应用和测试都不写入用户或计算机的根证书库。 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { get as getHttps } from 'node:https'
import { X509Certificate } from 'node:crypto'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'
import { isolate } from './fixtures/memory.mjs'
import { createViteProject } from './vite-project.mjs'
import { launchClient } from './https-desktop.mjs'

const require = createRequire(import.meta.url)
const readSecure = async (url, root) => {
  const request = getHttps(url, {
    agent: false,
    ca: root.toString(),
    rejectUnauthorized: true,
    timeout: 4000
  })
  const [response] = await once(request, 'response')
  assert(response.socket.authorized)
  assert.equal(response.statusCode, 200)
  let result = ''
  for await (const chunk of response) result += chunk.toString()
  return JSON.parse(result)
}

const testProject = async () => {
  if (process.platform !== 'win32') {
    console.log('仅在 Windows 验证内存证书库。')
    return
  }
  const directory = await mkdtemp(join(tmpdir(), 'wavelock-memory-'))
  const output = resolve('.artifact/desktop')
  const publicFile = join(directory, 'test-ca.cer')
  const cancelled = publicFile + '.decline'
  const profile = join(directory, 'user')
  let project
  const server = createServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(302, { location: 'http://127.0.0.1:' + server.address().port + '/' }).end()
      return
    }
    if (!req.url.startsWith('/api/')) return project.serve(req, res)
    res.setHeader('content-type', 'application/json;charset=utf-8')
    res.end(JSON.stringify({ message: '本地服务已连接', url: req.url, host: req.headers.host }))
  })
  let app
  try {
    await mkdir(output, { recursive: true })
    await isolate(directory)
    await writeFile(cancelled, 'decline')
    project = await createViteProject(directory, server)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + server.address().port
    app = await electron.launch({
      executablePath: require('electron'),
      args: ['--user-data-dir=' + profile, directory],
      env: { ...process.env, WAVELOCK_TEST_PUBLIC: publicFile }
    })
    await app.evaluate(({ shell }) => {
      shell.openExternal = async (value) => {
        globalThis.testProjectUrl = value
      }
    })
    const main = await app.firstWindow()
    main.setDefaultTimeout(16000)
    await main.emulateMedia({ reducedMotion: 'reduce' })
    const errors = []
    main.on('pageerror', (e) => errors.push(e.message))
    const button = (name) => main.getByRole('button', { name, exact: true })
    const snapshot = () => main.evaluate(async () => (await window.wavelock.snapshot()).data)
    const shot = async (name) =>
      main.screenshot({ path: join(output, name + '.png'), scale: 'css', animations: 'disabled' })
    const toggle = main.getByRole('switch', { name: '允许 HTTPS' })
    const address = main.getByLabel('HTTPS 站点', { exact: true })
    const waitForActive = () => main.getByRole('switch', { name: '允许 HTTPS', checked: true }).waitFor()
    await button('代理规则').waitFor()
    await button('代理设置').click()
    await main.getByLabel('代理端口').fill(String(server.address().port))
    await button('保存端口').click()
    await button('HTTPS 范围').click()
    await address.fill(origin + '/app?token=private#section')
    await button('开启 HTTPS').click()
    await button('安装并继续').waitFor()
    assert.equal((await snapshot()).https.certificate, null)
    assert(!existsSync(publicFile))
    await button('安装并继续').click()
    await main.getByRole('dialog').getByRole('alert').filter({ hasText: '安装已取消' }).waitFor()
    const declined = await snapshot()
    assert.equal(declined.https.isEnabled, false)
    assert.equal(declined.https.certificate.isTrusted, false)
    assert.equal(declined.proxy.isRunning, false)
    assert(!existsSync(publicFile))
    await shot('project-declined')
    await rm(cancelled)
    await button('安装并继续').click()
    await main.getByRole('dialog', { name: '代理端口不可用' }).waitFor()
    await main.getByRole('alert').filter({ hasText: '已被占用' }).waitFor()
    assert.equal((await snapshot()).https.certificate.isTrusted, true)
    assert.equal((await snapshot()).https.isEnabled, false)
    await button('自动选端口并继续').click()
    await waitForActive()
    const first = await snapshot()
    const root = new X509Certificate(await readFile(publicFile))
    assert.equal(first.https.certificate.fingerprint, root.fingerprint256)
    assert.equal(first.https.certificate.isTrusted, true)
    assert.equal(first.https.preview.target, origin)
    const url = first.https.preview.origin
    assert.equal(first.https.preview.url, url + '/app?token=private#section')
    assert.equal(first.https.certificate.sites.length, 1)
    assert.equal(first.https.certificate.isLegacy, false)
    assert.equal(
      new Date(first.https.certificate.expiresAt).getUTCFullYear(),
      new Date().getUTCFullYear() + 10
    )
    await button('HTTPS 范围').click()
    const siteAddress = 'https://api.wavelock.example:8443'
    await main
      .getByLabel('HTTPS 站点', { exact: true })
      .fill('localhost:' + first.proxy.port + '\n' + siteAddress)
    await button('应用范围').click()
    await main.getByRole('dialog').getByRole('alert').filter({ hasText: '项目端口与代理端口相同' }).waitFor()
    assert.equal(await button('安装并继续').count(), 0)
    assert.equal((await snapshot()).https.preview.origin, url)
    assert.deepEqual((await snapshot()).https.certificate.sites, first.https.certificate.sites)
    await main.keyboard.press('Escape')
    await main.getByRole('dialog').waitFor({ state: 'detached' })
    await button('HTTPS 范围').click()
    const list = main.getByLabel('HTTPS 站点', { exact: true })
    await list.fill((await list.inputValue()) + '\n' + siteAddress)
    await button('填入自检站点').click()
    await button('应用范围').click()
    await main.getByRole('dialog').waitFor({ state: 'detached' })
    const extended = await snapshot()
    assert.equal(extended.https.preview.origin, url)
    assert.equal(extended.https.certificate.fingerprint, root.fingerprint256)
    assert.equal(extended.https.activeSites.length, 3)
    assert(extended.https.activeSites.includes(siteAddress))
    assert.equal(extended.https.startedAt, first.https.startedAt)
    await button('HTTPS 范围').click()
    await main.getByLabel('HTTPS 站点', { exact: true }).fill(origin + '/app?token=private#section')
    await button('应用范围').click()
    await main.getByRole('dialog').waitFor({ state: 'detached' })
    assert.deepEqual((await snapshot()).https.activeSites, first.https.activeSites)
    assert.equal((await snapshot()).https.preview.origin, url)
    await button('打开项目').click()
    await main.waitForFunction(async () => (await window.wavelock.snapshot()).data.https.isEnabled)
    assert.equal(await app.evaluate(() => globalThis.testProjectUrl), url + '/app?token=private#section')
    const result = await readSecure(url + '/api/project', root)
    assert.equal(result.message, '本地服务已连接')
    assert.equal(result.host, new URL(origin).host)
    const browser = await launchClient(directory, publicFile)
    try {
      if (browser) {
        const tab = await browser.newPage()
        const res = await tab.goto(url + '/api/project')
        assert.equal((await res.securityDetails()).issuer, first.https.certificate.name)
        assert.equal((await res.json()).message, '本地服务已连接')
        await project.check(tab, url)
        console.log('临时 Firefox 无代理、正常校验证书，已连接本机 HTTPS 入口。')
      }
    } finally {
      await browser?.close()
    }
    await button('网络请求').click()
    await main.locator('.request-item').filter({ hasText: 'api/project' }).first().click()
    await button('响应').click()
    await button('修改响应').click()
    await main.getByLabel('message', { exact: true }).fill('调试成功')
    await button('应用修改').click()
    assert.equal((await readSecure(url + '/api/project', root)).message, '调试成功')
    await button('本次字段修改').click()
    await button('恢复 1 项').waitFor()
    await shot('edits')
    await main.keyboard.press('Escape')
    await button('代理规则').click()
    assert.equal(await button('本次字段修改').count(), 0)
    await button('网络请求').click()
    await toggle.click()
    await main.getByRole('switch', { name: '允许 HTTPS', checked: false }).waitFor()
    assert.equal(await button('网络请求').getAttribute('aria-pressed'), 'true')
    await button('代理规则').click()
    await button('HTTPS 范围').click()
    await address.waitFor()
    assert.equal((await snapshot()).proxy.isRunning, true)
    await assert.rejects(readSecure(url + '/api/project', root))
    await address.fill(origin)
    await button('开启 HTTPS').click()
    await waitForActive()
    const second = await snapshot()
    assert.equal(second.https.certificate.fingerprint, first.https.certificate.fingerprint)
    assert.equal(
      (await readSecure(second.https.preview.origin + '/api/project', root)).message,
      '本地服务已连接'
    )
    await main.waitForFunction(async () => (await window.wavelock.snapshot()).data.https.connections > 0)
    await button('HTTPS 范围').click()
    await button('复制 HTTPS 入口地址').waitFor()
    await shot('project-active')
    await main.keyboard.press('Escape')
    await shot('global-https')
    await toggle.click()
    await main.getByRole('switch', { name: '允许 HTTPS', checked: false }).waitFor()
    assert.equal(await button('代理规则').getAttribute('aria-pressed'), 'true')
    await toggle.click()
    await waitForActive()
    assert.equal(await button('代理规则').getAttribute('aria-pressed'), 'true')
    assert.equal((await snapshot()).https.certificate.fingerprint, root.fingerprint256)
    assert.equal((await snapshot()).https.preview.target, origin)
    await button('停止代理').click()
    await button('启动代理').waitFor()
    assert.equal((await snapshot()).https.isEnabled, false)
    assert.equal(await toggle.getAttribute('aria-checked'), 'true')
    await button('启动代理').click()
    await button('打开项目').waitFor()
    assert.equal((await snapshot()).https.preview.target, origin)
    await button('停止代理').click()
    await button('启动代理').waitFor()
    await toggle.click()
    await button('HTTPS 范围').click()
    await button('管理证书').click()
    await button('移除信任').click()
    await button('取消').click()
    assert(existsSync(publicFile))
    await button('移除信任').click()
    await button('确认移除').click()
    await main.getByText('Windows 未信任', { exact: true }).waitFor()
    assert(!existsSync(publicFile))
    const actions = (await readFile(publicFile + '.log', 'utf8')).trim().split(' ')
    assert.deepEqual(
      actions.filter((action) => action !== 'check'),
      ['install', 'install', 'remove']
    )
    assert.equal((await snapshot()).https.certificate.isTrusted, false)
    assert.deepEqual(errors, [])
    console.log(
      'Windows 内存证书库通过安装取消、重试、复查、证书复用与移除测试。本地 HTTPS 入口、打开链接、字段修改和关闭通过。'
    )
  } catch (error) {
    if (existsSync(publicFile + '.log'))
      console.log('内存库操作', await readFile(publicFile + '.log', 'utf8'))
    if (app)
      await app
        .windows()[0]
        ?.screenshot({ path: join(output, 'failure-project.png'), scale: 'css' })
        .catch(() => {})
    throw error
  } finally {
    await app?.close()
    await project?.close()
    server.closeAllConnections()
    server.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 4 })
  }
}
await testProject()
