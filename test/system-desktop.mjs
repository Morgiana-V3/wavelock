/** 使用临时用户目录和文件版 WinINet，真实 Electron、Chromium PAC 与内存证书库一起验收。 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'
import { createServer as createVite } from 'vite'
import { isolate } from './fixtures/memory.mjs'

const require = createRequire(import.meta.url)
const installFake = async (directory) => {
  const folder = join(directory, 'out/main')
  const tool = join(folder, 'WAVELOCK.SystemProxy.exe')
  const original = await readFile(tool)
  const vite = await createVite({
    configFile: false,
    server: { watch: null, middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true, include: [] }
  })
  try {
    const { buildSystemProxy } = await vite.ssrLoadModule('/script/build-system.ts')
    assert.equal(buildSystemProxy(folder, resolve('test/fixtures/WinInet.cs')), tool)
  } finally {
    await vite.close()
  }
  const fake = await readFile(tool)
  assert(!fake.equals(original))
  assert(!fake.includes('wininet.dll'))
  assert(fake.includes(Buffer.from('test-settings.txt', 'utf16le')))
  return join(folder, 'test-settings.txt')
}

const exercise = async ({ initial, output, expectedCount, isRealProfile = false }) => {
  const directory = await mkdtemp(join(tmpdir(), 'wavelock-routing-'))
  const user = join(directory, 'user')
  const files = resolve(output)
  const rootFile = join(directory, 'test-ca.cer')
  const backend = createServer((req, res) => {
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ url: req.url, host: req.headers.host }))
  })
  let app
  try {
    await mkdir(files, { recursive: true })
    await mkdir(user)
    await isolate(directory)
    const file = await installFake(directory)
    const previous = '3\n\n127.0.0.1:9911\n<local>;localhost;127.*;10.*;192.168.*'
    await writeFile(file, previous)
    const address = async () => (await readFile(file, 'utf8')).split('\n')[1]
    backend.listen(0, '127.0.0.1')
    await once(backend, 'listening')
    const localPort = backend.address().port
    const first = randomUUID()
    const second = randomUUID()
    const rule = (site, address, path = '/*', extra = {}) => ({
      id: randomUUID(),
      isEnabled: true,
      site,
      path,
      method: '*',
      includeChildren: false,
      action: { kind: 'host', address, ...extra }
    })
    const settings = initial ?? {
      activeId: first,
      port: localPort,
      isRecordingAll: false,
      profiles: [
        {
          id: first,
          name: '开发环境',
          rules: [
            rule('app.dev.test', '127.0.0.1:' + localPort, '/*', { localHttp: true, exclude: '/shared/' }),
            rule('portal.dev.test', '192.0.2.88', '/assets/*', { via: '127.0.0.1:7890' }),
            rule('portal.dev.test', '127.0.0.1:' + localPort, '/*', { localHttp: true }),
            rule('static.dev.test', '192.0.2.11', '/*', { via: '127.0.0.1:7890' })
          ]
        },
        { id: second, name: '测试环境', rules: [rule('new.dev.test', '127.0.0.1:' + localPort)] }
      ]
    }
    const current = settings.profiles.find((p) => p.id === settings.activeId)
    const firstHost = current.rules[0].site
    const other = settings.profiles.find((p) => p.id !== current.id && p.rules.length > 0)
    const configPath = join(user, 'profiles-v2.json')
    await writeFile(configPath, JSON.stringify(settings))
    app = await electron.launch({
      executablePath: require('electron'),
      args: ['--user-data-dir=' + user, '--disable-backgrounding-occluded-windows', directory],
      env: { ...process.env, WAVELOCK_TEST_PUBLIC: rootFile }
    })
    const main = await app.firstWindow()
    main.setDefaultTimeout(17000)
    await main.emulateMedia({ reducedMotion: 'reduce' })
    const errors = []
    main.on('pageerror', (e) => errors.push(e.message))
    const action = (name) => main.getByRole('button', { name, exact: true })
    const toggle = (name) => main.getByRole('switch', { name, exact: true })
    const system = toggle('系统代理')
    const https = toggle('允许 HTTPS')
    const snapshot = () => main.evaluate(async () => (await window.wavelock.snapshot()).data)
    const shot = async (name) => {
      await main.mouse.move(490, 30)
      await main.evaluate(() => document.fonts.ready)
      await main.screenshot({ path: join(files, name + '.png'), scale: 'css', animations: 'disabled' })
    }
    const proxyFor = async (pac, urls) =>
      app.evaluate(
        async ({ session }, { pac, urls }) => {
          const probe = session.fromPartition('pac-test-' + Date.now(), { cache: false })
          await probe.setProxy({ mode: 'pac_script', pacScript: pac })
          const result = await Promise.all(urls.map((url) => probe.resolveProxy(url)))
          await probe.setProxy({ mode: 'direct' })
          await probe.closeAllConnections()
          return result
        },
        { pac, urls }
      )
    await system.waitFor()
    assert.equal((await snapshot()).activeId, settings.activeId)
    // 界面规则还带有原文位置，只核对迁移前填写的内容。
    assert.partialDeepStrictEqual((await snapshot()).rules, current.rules)
    assert.equal(await system.getAttribute('aria-checked'), 'false')
    await shot('system-home')
    const row = main.locator('.rule-item')
    assert.equal(await row.count(), current.rules.length)
    await row.first().getByRole('button', { name: '编辑', exact: true }).click()
    assert.equal(await main.getByLabel('排除路径').inputValue(), current.rules[0].action.exclude)
    assert(await main.getByRole('checkbox', { name: /允许回退到 HTTP/ }).isChecked())
    await shot('system-local-rule')
    await action('保存规则').click()
    await main.getByRole('dialog').waitFor({ state: 'detached' })
    await row
      .nth(current.rules.findIndex((r) => r.action.via))
      .getByRole('button', { name: '编辑', exact: true })
      .click()
    assert.equal(
      await main.getByLabel('上游 HTTP 代理').inputValue(),
      current.rules.find((r) => r.action.via).action.via
    )
    await shot('system-remote-rule')
    await action('取消').click()
    await main.getByRole('dialog').waitFor({ state: 'detached' })
    // 使用随机端口，不触碰用户当前的监听地址。
    await action('代理设置').click()
    await action('随机换一个端口').click()
    await action('保存端口').click()
    await action('启动代理').click()
    await action('停止代理').waitFor()
    await action('停止代理').click()
    await action('启动代理').waitFor()
    await system.click()
    await main.getByRole('switch', { name: '系统代理', checked: true }).waitFor()
    const active = await snapshot()
    assert.equal(active.proxy.system, 'manual')
    assert(active.proxy.isRunning)
    const url = await address()
    const port = active.proxy.port
    const candidates = [...new Set(current.rules.map((r) => r.site))]
    assert.equal(candidates.length, expectedCount)
    const check = await proxyFor(url, [
      ...candidates.map((name) => 'https://' + name + '/'),
      'wss://' + firstHost + '/hmr',
      'https://other.test/',
      'http://localhost/',
      'http://192.168.1.1/',
      'https://10.1.1.1/'
    ])
    for (const result of check.slice(0, expectedCount + 1))
      assert(result.startsWith('PROXY 127.0.0.1:' + port), result)
    assert.deepEqual(check.slice(-4), ['PROXY 127.0.0.1:9911', 'DIRECT', 'DIRECT', 'DIRECT'])
    assert.equal((await snapshot()).requests.length, 0)
    await https.click()
    await action('安装并继续').click()
    await main.getByRole('switch', { name: '允许 HTTPS', checked: true }).waitFor()
    const enabled = await snapshot()
    assert.equal(enabled.https.activeSites.length, expectedCount)
    assert(enabled.https.followsRules)
    assert.deepEqual(new Set(enabled.https.activeSites), new Set(candidates.map((name) => 'https://' + name)))
    await shot('system-active')
    if (!isRealProfile) {
      const result = await app.evaluate(
        async ({ session }, { url, site }) => {
          const browser = session.fromPartition('local-proxy-only', { cache: false })
          await browser.setProxy({ mode: 'pac_script', pacScript: url })
          const response = await browser.fetch('http://' + site + '/project?test=1')
          const value = await response.json()
          await browser.setProxy({ mode: 'direct' })
          await browser.closeAllConnections()
          return value
        },
        { url, site: firstHost }
      )
      assert.deepEqual(result, { url: '/project?test=1', host: firstHost })
    }
    await main.getByLabel('切换环境').selectOption(other.id)
    await main.waitForFunction(
      async (id) => (await window.wavelock.snapshot()).data.activeId === id,
      other.id
    )
    await main.waitForFunction(
      async () => (await window.wavelock.snapshot()).data.https.activeSites.length === 1
    )
    await main.waitForFunction(() => !document.querySelector('.profile-select').disabled)
    assert.notEqual(await address(), url)
    const refreshed = await proxyFor(await address(), [
      'https://' + firstHost + '/',
      'https://' + other.rules[0].site + '/'
    ])
    assert.equal(refreshed[0], 'PROXY 127.0.0.1:9911')
    assert(refreshed[1].startsWith('PROXY 127.0.0.1:' + port))
    await system.click()
    await main.getByRole('switch', { name: '系统代理', checked: false }).waitFor()
    assert.equal(await readFile(file, 'utf8'), previous)
    assert((await snapshot()).proxy.isRunning)
    await system.click()
    await main.getByRole('switch', { name: '系统代理', checked: true }).waitFor()
    await action('停止代理').click()
    await action('启动代理').waitFor()
    assert.equal(await readFile(file, 'utf8'), previous)
    await system.click()
    await main.getByRole('switch', { name: '系统代理', checked: true }).waitFor()
    assert.deepEqual(errors, [])
    await app.close()
    app = undefined
    assert.equal(await readFile(file, 'utf8'), previous)
    console.log(
      '系统分流桌面验收通过。' +
        expectedCount +
        ' 个域名，编辑保留、自动启动、PAC、HTTPS 范围、环境更新、停用与退出恢复均已验证。'
    )
  } catch (error) {
    await app
      ?.windows()[0]
      ?.screenshot({ path: join(files, 'failure-system.png'), scale: 'css' })
      .catch(() => {})
    throw error
  } finally {
    await app?.close()
    backend.closeAllConnections()
    backend.close()
    await rm(directory, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 })
  }
}
if (
  process.platform === 'win32' &&
  process.argv[1] &&
  resolve(process.argv[1]).toLowerCase() === resolve('test/system-desktop.mjs').toLowerCase()
) {
  await exercise({ output: '.artifact/desktop', expectedCount: 3 })
}
export { exercise }
