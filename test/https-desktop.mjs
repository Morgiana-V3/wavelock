/** 桌面 HTTPS 验收。只让临时测试客户端信任一次性证书，不写 Windows 或日常浏览器的设置。 */
import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { join, resolve } from 'node:path'
import { connect as connectTls } from 'node:tls'
import { firefox } from 'playwright-core'
import { checkExtension } from './extension.mjs'

const site = 'https://check.wavelock.test'
const url = site + '/api/status'
const external = 'https://api.wavelock.example:8443'

/** 这个客户端有自己的信任链，操作系统证书库中不需要导入测试根。 */
const probe = async (port, root, origin = site) => {
  const address = new URL(origin)
  const operation = request({
    host: '127.0.0.1',
    port,
    method: 'CONNECT',
    path: address.hostname + ':' + (address.port || '443'),
    agent: false
  })
  const connected = once(operation, 'connect')
  operation.end()
  const [response, socket] = await connected
  assert.equal(response.statusCode, 200)
  const tls = connectTls({
    socket,
    ca: root.toString(),
    servername: address.hostname,
    rejectUnauthorized: true,
    ALPNProtocols: ['http/1.1']
  })
  await once(tls, 'secureConnect')
  assert(tls.authorized)
  assert.equal(tls.getPeerCertificate().issuer.CN, root.subject.slice(3))
  tls.write('GET /api/status HTTP/1.1\r\nHost: ' + address.host + '\r\nConnection: close\r\n\r\n')
  let raw = ''
  for await (const data of tls) raw += data.toString()
  assert(raw.startsWith('HTTP/1.1 200'))
  return raw
}

/** 按项目内安装的 Playwright 测试运行时创建临时配置，策略和证书仅作用于该次临时测试。 */
const launchClient = async (profile, certPath, port) => {
  const runtime = resolve('.artifact/browser-test')
  const version = existsSync(runtime) && (await readdir(runtime)).find((name) => /^firefox-\d+$/.test(name))
  if (!version) {
    console.warn('没有项目内的 Firefox 测试运行时，保留独立 TLS 客户端验收。')
    return
  }
  const folder = join(runtime, version, 'firefox')
  const policy = join(profile, 'policies.json')
  const config = {
    policies: { Certificates: { Install: [certPath] }, DisableAppUpdate: true, DisableTelemetry: true }
  }
  await writeFile(policy, JSON.stringify(config))
  const browser = await firefox.launchPersistentContext(join(profile, 'firefox-test-profile'), {
    executablePath: join(folder, 'firefox.exe'),
    headless: true,
    ignoreHTTPSErrors: false,
    env: { ...process.env, PLAYWRIGHT_FIREFOX_POLICIES_JSON: policy },
    firefoxUserPrefs: {
      'network.proxy.type': port ? 2 : 0,
      'network.proxy.autoconfig_url': port ? 'http://127.0.0.1:' + port + '/proxy.pac' : '',
      'devtools.jsonview.enabled': false
    }
  })
  browser.setDefaultTimeout(10000)
  return browser
}

const checkHttps = async ({ main, button, shot, snapshot, hasText, profile, resize, extension }) => {
  assert.equal((await snapshot()).https.isEnabled, false)
  assert.equal((await snapshot()).https.certificate, null)
  await button('网络请求').click()
  const toggle = main.getByRole('switch', { name: '允许 HTTPS' })
  await toggle.click()
  await button('安装并继续').waitFor()
  assert.equal(await main.getByLabel('HTTPS 站点', { exact: true }).count(), 0)
  assert(!('pending' in (await snapshot()).https))
  await shot('certificate-review')
  await button('仅生成证书').click()
  await button('打开证书').waitFor({ timeout: 15000 })
  await hasText('Windows 未信任')
  assert(await button('安装并继续').isEnabled())
  const previous = (await snapshot()).https.certificate
  assert.equal(previous.sites.length, 0)
  assert.equal(previous.isLegacy, false)
  assert.equal(previous.isTrusted, false)
  await shot('certificate')
  await resize(820, 560)
  await shot('certificate-compact')
  await resize(1366, 768)
  const certPath = join(profile, 'WAVELOCK-test.cer')
  await button('导出公开证书').click()
  await main.getByLabel('文件名', { exact: true }).fill('WAVELOCK-test')
  await button('保存').click()
  await hasText('已导出公开证书，不含私钥。')
  const root = new X509Certificate(await readFile(certPath))
  assert.equal(root.fingerprint256, previous.fingerprint)
  assert(root.ca)
  const saved = await readFile(join(profile, 'development-sites.json'), 'utf8')
  assert(!saved.includes('PRIVATE KEY'))
  assert.deepEqual(Object.keys(JSON.parse(saved)).sort(), ['root', 'signer', 'version'])
  assert.equal(JSON.parse(saved).version, 2)
  await main.locator('summary').filter({ hasText: '使用独立证书库的软件' }).click()
  await main.getByLabel('我已在该软件里单独信任这张证书').check()
  await button('开启 HTTPS').click()
  const connected = main.getByRole('switch', { name: '允许 HTTPS', checked: true })
  const retry = button('自动选端口并继续')
  await connected.or(retry).first().waitFor()
  if (await retry.isVisible()) await retry.click()
  await connected.waitFor()
  await main.getByRole('dialog').waitFor({ state: 'detached' })
  assert.equal(await button('网络请求').getAttribute('aria-pressed'), 'true')
  const initial = await snapshot()
  assert.equal(initial.https.followsRules, true)
  assert.deepEqual(initial.https.manualSites, [])
  assert.equal(
    initial.https.activeSites.includes('https://api.wavelock.test'),
    initial.rules.some((r) => r.site === 'api.wavelock.test' && r.isEnabled)
  )
  await button('代理规则').click()
  await shot('global-ready')
  await button('HTTPS 范围').click()
  const input = main.getByLabel('HTTPS 站点', { exact: true })
  await input.fill('*.invalid.test')
  assert(await button('应用范围').isDisabled())
  await main.keyboard.press('Escape')
  await main.getByRole('dialog').waitFor({ state: 'detached' })

  // .example 是保留的示例后缀。这里只将调试范围填入应用，在本机模拟响应。
  const previousCount = (await snapshot()).requests.length
  await button('HTTPS 范围').click()
  await main.getByLabel('跟随代理规则').uncheck()
  await input.fill(external + '/api/status?token=private')
  await button('应用范围').click()
  await main.getByRole('dialog').waitFor({ state: 'detached', timeout: 13000 })
  const direct = await snapshot()
  assert.deepEqual(direct.https.activeSites, [external])
  assert.equal(direct.https.certificate.fingerprint, root.fingerprint256)
  assert(!JSON.stringify(direct.https).includes('private'))
  assert.equal(direct.requests.length, previousCount)
  assert.equal(await main.getByRole('dialog').count(), 0)
  assert.equal(await button('安装并继续').count(), 0)
  await shot('https-direct')
  await button('代理规则').click()
  await button('新建规则').first().click()
  await main.getByRole('dialog').getByRole('button', { name: '模拟响应', exact: true }).click()
  await main.getByLabel('原地址', { exact: true }).fill(external + '/api/status')
  await main.locator('textarea.json').fill('{"message":"本机规则已生效"}')
  assert.equal(await button('保存并启动代理').count(), 0)
  await button('保存规则').click()
  await main.getByRole('dialog').waitFor({ state: 'detached' })
  assert((await probe(direct.proxy.port, root, external)).includes('本机规则已生效'))
  // 删除手动选择后由规则控制站点，启停规则无需再次安装证书或打开独立窗口。
  await button('HTTPS 范围').click()
  await main.getByLabel('跟随代理规则').check()
  await input.fill('')
  await button('应用范围').click()
  await main.getByRole('dialog').waitFor({ state: 'detached' })
  const sourceRule = (checked) =>
    main.getByRole('switch', { name: /^启用 .*api\.wavelock\.example:8443\/api\/status/, checked })
  assert((await snapshot()).https.activeSites.includes(external))
  assert.deepEqual((await snapshot()).https.manualSites, [])
  await shot('rules-https-active')
  await sourceRule(true).click()
  await sourceRule(false).waitFor()
  assert(!(await snapshot()).https.activeSites.includes(external))
  await sourceRule(false).click()
  await sourceRule(true).waitFor()
  assert((await snapshot()).https.activeSites.includes(external))
  assert((await probe(direct.proxy.port, root, external)).includes('本机规则已生效'))
  await button('HTTPS 范围').click()
  await main.getByLabel('跟随代理规则').uncheck()
  await input.fill(external)
  await button('应用范围').click()
  await main.getByRole('dialog').waitFor({ state: 'detached' })
  await button('HTTPS 范围').click()
  await button('清空范围').click()
  await shot('https-rule-picker')
  await button('填入规则域名').click()
  const origins = (await input.inputValue()).split('\n')
  assert(origins.includes(external))
  assert.equal(new Set(origins).size, origins.length)
  await shot('https-from-rules')
  await main.keyboard.press('Escape')
  await main.getByRole('dialog').waitFor({ state: 'detached' })
  assert.deepEqual((await snapshot()).https.activeSites, [external])
  await button('HTTPS 范围').click()
  await input.fill('https://spare.dev.test:8443')
  await button('填入自检站点').click()
  await shot('certificate-sites')
  await button('应用范围').click()
  await main.getByRole('dialog').waitFor({ state: 'detached' })
  const extended = await snapshot()
  assert.deepEqual(
    new Set(extended.https.certificate.sites),
    new Set([...initial.https.certificate.sites, external, 'https://spare.dev.test:8443', site])
  )
  assert.equal(extended.https.certificate.fingerprint, previous.fingerprint)
  assert.equal(extended.https.activeSites.length, 2)
  await button('HTTPS 范围').click()
  await input.fill(site)
  await button('应用范围').click()
  await main.getByRole('dialog').waitFor({ state: 'detached' })
  await button('网络请求').click()
  await button('HTTPS 范围').click()
  assert.equal(await input.inputValue(), site)
  await button('清空范围').click()
  await button('应用范围').click()
  await main.getByRole('dialog').waitFor({ state: 'detached' })
  assert.deepEqual((await snapshot()).https.activeSites, [])
  assert.equal((await snapshot()).https.isEnabled, true)
  assert.equal(await button('网络请求').getAttribute('aria-pressed'), 'true')
  await button('HTTPS 范围').click()
  await button('填入自检站点').click()
  await button('应用范围').click()
  await main.getByRole('dialog').waitFor({ state: 'detached' })
  await button('代理规则').click()
  const state = await snapshot()
  assert.deepEqual(state.https.activeSites, [site])
  assert.equal(state.proxy.isRunning, true)
  const port = state.proxy.port
  const pac = async () => await (await fetch('http://127.0.0.1:' + port + '/proxy.pac')).text()
  assert((await pac()).includes(site))
  assert(!(await pac()).includes('spare.dev.test'))
  const scopedPac = await (await fetch('http://127.0.0.1:' + port + '/https.pac')).text()
  assert(!scopedPac.includes(external))
  console.log('普通域名在本机直接接入，TLS 和响应规则已验证，无需在网站上发布文件。')
  assert((await probe(port, root)).includes('HTTPS 已连接'))
  const browser = await launchClient(profile, certPath, port)
  try {
    const tab = await browser?.newPage()
    let original
    if (tab) {
      const result = await tab.goto(url)
      assert.equal(result.status(), 200)
      original = await result.json()
      assert.equal(original.message, 'HTTPS 已连接')
      const details = await result.securityDetails()
      assert.equal(details.issuer, previous.name)
      console.log('Firefox 临时配置已通过 PAC 验证本站证书及 ' + details.protocol + ' 连接。')
    }
    await button('HTTPS 范围').click()
    await button('复制自检地址').waitFor()
    await shot('https-active')
    await resize(820, 560)
    await shot('https-compact')
    assert(await main.locator('.view--title-bar').evaluate((bar) => bar.scrollWidth <= bar.clientWidth + 1))
    await resize(1366, 768)
    await main.keyboard.press('Escape')
    await button('网络请求').click()
    await main.getByLabel('请求来源').selectOption('https')
    await main.getByLabel('搜索请求', { exact: true }).fill(site + '/')
    assert.equal(await main.getByLabel('请求来源').inputValue(), 'https')
    assert.equal(await main.getByLabel('搜索请求', { exact: true }).inputValue(), site + '/')
    await button('重置筛选').click()
    await main.getByLabel('请求来源').selectOption('https')
    assert.equal(await main.getByLabel('搜索请求', { exact: true }).inputValue(), '')
    await main.locator('.request-item').filter({ hasText: 'check.wavelock.test/api/status' }).first().click()
    await button('响应').click()
    await button('修改响应').waitFor()
    await shot('https-response')
    await button('修改响应').click()
    await main.getByLabel('message', { exact: true }).fill('已更新节目标题')
    await shot('https-fields')
    await button('应用修改').click()
    await main.getByRole('dialog').waitFor({ state: 'detached' })
    assert.equal((await snapshot()).responseEdits.length, 1)
    assert((await probe(port, root)).includes('已更新节目标题'))
    if (tab) {
      const fresh = await (await tab.reload()).json()
      assert.equal(fresh.message, '已更新节目标题')
      assert.equal(fresh.path, original.path)
      assert.notEqual(fresh.time, original.time)
      assert.equal(fresh.service, original.service)
      console.log('单个字段已更新，时间仍由原服务实时返回。')
    }
    await main.locator('.request-item').filter({ hasText: '已改 1 项' }).first().click()
    await main.locator('code.component--payload').filter({ hasText: '已更新节目标题' }).waitFor()
    await shot('https-field-result')
    await button('恢复原响应').click()
    await button('恢复原响应').waitFor({ state: 'detached' })
    assert.equal((await snapshot()).responseEdits.length, 0)
    assert((await probe(port, root)).includes('HTTPS 已连接'))
    if (tab) assert.equal((await (await tab.reload()).json()).message, 'HTTPS 已连接')
    const latest = main.locator('.request-item').filter({ hasText: 'check.wavelock.test/api/status' }).first()
    await latest.locator('.rule').waitFor({ state: 'detached' })
    await latest.click()
    await main.locator('code.component--payload').filter({ hasText: 'HTTPS 已连接' }).waitFor()
    await button('修改响应').click()
    await button('固定返回 JSON').click()
    const value = main.locator('textarea.json')
    assert.equal(JSON.parse(await value.inputValue()).message, 'HTTPS 已连接')
    assert.equal(await main.getByLabel('原地址', { exact: true }).inputValue(), url)
    await value.fill('{"message":"本机改写成功"}')
    await shot('https-edit')
    await button('保存规则').click()
    await main.getByRole('dialog').waitFor({ state: 'detached' })
    assert((await probe(port, root)).includes('本机改写成功'))
    if (tab) {
      const changed = await tab.reload()
      assert.deepEqual(await changed.json(), { message: '本机改写成功' })
      console.log('原浏览器标签页刷新后收到工作台写入的 JSON。')
    }
    const changed = main
      .locator('.request-item')
      .filter({ hasText: 'check.wavelock.test/api/status' })
      .filter({ hasText: '模拟响应' })
      .first()
    await changed.click()
    await main.locator('code.component--payload').filter({ hasText: '本机改写成功' }).waitFor()
    await shot('https-changed')
    await button('代理规则').click()
    await button('检查网址').click()
    await main.getByLabel('待检查网址').fill(url)
    await main.getByRole('dialog').getByText(url).first().waitFor()
    assert.equal(await button('设置 HTTPS 范围').count(), 0)
    await button('完成').click()
    await main.getByRole('switch', { name: '启用 ' + url, exact: true }).click()
    await main.getByRole('switch', { name: '启用 ' + url, exact: true, checked: false }).waitFor()
    assert((await probe(port, root)).includes('HTTPS 已连接'))
    if (tab) assert.equal((await (await tab.reload()).json()).message, 'HTTPS 已连接')
  } finally {
    await browser?.close()
  }
  await checkExtension({ path: extension, port, url, untrusted: true })
  await button('代理规则').click()
  await toggle.click()
  await connected.waitFor({ state: 'hidden' })
  assert.equal((await snapshot()).https.isEnabled, false)
  assert.equal((await snapshot()).proxy.isRunning, true)
  assert(!(await pac()).includes(site))
  await button('停止代理').click()
  await button('停止代理').waitFor({ state: 'hidden' })
  await toggle.click()
  await connected.waitFor()
  assert.deepEqual((await snapshot()).https.activeSites, [site])
  assert.equal((await snapshot()).https.isEnabled, true)
}

/** 真实结束并重启整个应用。主进程须重用原证书，且不能延续上一轮的接入和修改。 */
const checkRestoredCertificate = async ({ main, button, profile, snapshot, shot }) => {
  const root = new X509Certificate(await readFile(join(profile, 'WAVELOCK-test.cer')))
  const restored = await snapshot()
  assert.equal(restored.https.certificate.fingerprint, root.fingerprint256)
  assert.equal(restored.https.isEnabled, false)
  assert.equal(restored.https.startedAt, null)
  assert.equal(restored.proxy.isRunning, false)
  assert.equal(restored.requests.length, 0)
  assert.deepEqual(restored.responseEdits, [])
  await button('HTTPS 范围').click()
  await main.getByLabel('跟随代理规则').uncheck()
  await main.getByLabel('HTTPS 站点', { exact: true }).fill(site)
  await button('开启 HTTPS').click()
  await main.getByText('Windows 未信任', { exact: true }).waitFor({ timeout: 14000 })
  await main.locator('summary').filter({ hasText: '使用独立证书库的软件' }).click()
  await main.getByLabel('我已在该软件里单独信任这张证书').check()
  await button('开启 HTTPS').click()
  await main.getByRole('switch', { name: '允许 HTTPS', checked: true }).waitFor()
  const state = await snapshot()
  assert((await probe(state.proxy.port, root)).includes('HTTPS 已连接'))
  await button('停止代理').click()
  await button('停止代理').waitFor({ state: 'hidden' })
  assert.equal((await snapshot()).https.isEnabled, false)
  await button('HTTPS 范围').click()
  await button('管理证书').click()
  await button('删除本机证书').scrollIntoViewIfNeeded()
  await shot('certificate-manage')
  await button('删除本机证书').click()
  await button('确认删除').click()
  await button('仅生成证书').waitFor({ timeout: 13000 })
  assert.equal((await snapshot()).https.certificate, null)
  assert(!existsSync(join(profile, 'development-sites.json')))
  console.log(
    'HTTPS 桌面验收通过。证书导出、加密存储、客户端信任、单站点选择、响应修改与停用、真实重启与清理均正常。'
  )
}

export { checkHttps, checkRestoredCertificate, launchClient }
