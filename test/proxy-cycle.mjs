/** 以独立用户目录和内存证书库验证侧栏开关及代理启停。 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { X509Certificate } from 'node:crypto'
import { connect as connectTls } from 'node:tls'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { connect } from 'node:net'
import { WebSocket } from 'ws'
import { _electron as electron } from 'playwright-core'
import { isolate } from './fixtures/memory.mjs'

const directory = await mkdtemp(join(tmpdir(), 'wavelock-cycle-'))
let app
let page
const launch = async () => {
  app = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: ['--user-data-dir=' + join(directory, 'user'), directory],
    env: { ...process.env, WAVELOCK_TEST_PUBLIC: join(directory, 'test.cer') }
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(9000)
  page.on('pageerror', (error) => console.error(error.message))
  await page.getByRole('button', { name: '代理规则', exact: true }).waitFor()
}
const button = (name) => page.getByRole('button', { name, exact: true })
const toggle = (checked) => page.getByRole('switch', { name: '允许 HTTPS', checked })
const restart = async () => {
  await app.close()
  await launch()
}
const snapshot = () => page.evaluate(async () => (await window.wavelock.snapshot()).data)
const run = async (command) => {
  const result = await page.evaluate((input) => window.wavelock.run(input), command)
  assert(result.success, result.message)
}
try {
  await isolate(directory)
  await launch()
  const initial = await snapshot()
  await run({
    kind: 'editRules',
    profileId: initial.activeId,
    revision: initial.ruleRevision,
    text: 'app0.test 127.0.0.1:8080'
  })
  await run({ kind: 'startProxy', isAutomatic: true })
  await run({ kind: 'https', operation: { kind: 'createRoot' } })
  const { fingerprint } = (await snapshot()).https.certificate
  await run({ kind: 'https', operation: { kind: 'installCertificate', fingerprint } })
  const sites = Array.from({ length: 6 }, (_, i) => 'https://app' + i + '.test')
  await button('HTTPS 范围').click()
  await page.getByLabel('跟随代理规则', { exact: true }).uncheck()
  await page.getByLabel('HTTPS 站点', { exact: true }).fill(sites.join('\n'))
  await button('开启 HTTPS').click()
  await toggle(true).waitFor()
  const { port } = (await snapshot()).proxy
  await restart()
  await toggle(true).waitFor()
  assert.equal((await snapshot()).proxy.port, port)
  assert.deepEqual((await snapshot()).https.activeSites, sites)
  const ca = new X509Certificate(await readFile(join(directory, 'test.cer'))).toString()
  for (let i = 0; i < 3; i++) {
    const extension = new WebSocket('ws://127.0.0.1:' + port + '/wavelock/sync/rules', {
      origin: 'chrome-extension://' + 'a'.repeat(32)
    })
    await once(extension, 'message')
    const socket = connect(port, '127.0.0.1')
    socket.write('CONNECT app0.test:443 HTTP/1.1\r\nHost: app0.test:443\r\n\r\n')
    const [response] = await once(socket, 'data')
    assert.match(response.toString(), /^HTTP\/1.1 200/)
    const client = i === 0 ? socket : connectTls({ socket, ca, servername: 'app0.test' })
    if (client !== socket) await once(client, 'secureConnect')
    const signal = AbortSignal.timeout(5000)
    const closed = Promise.all([once(extension, 'close', { signal }), once(client, 'close', { signal })])
    const updates = []
    extension.on('message', (data) => updates.push(data.toString()))
    await button('停止代理').click()
    await button('启动代理').waitFor()
    await closed
    assert.deepEqual(updates, [])
    if (i === 0) await restart()
    await toggle(true).waitFor()
    assert.equal((await snapshot()).proxy.isRunning, false)
    assert.equal((await snapshot()).https.isEnabled, false)
    await button('启动代理').click()
    await page.locator('.stop-btn:enabled').waitFor()
    assert.deepEqual((await snapshot()).https.activeSites, sites)
  }
  await button('停止代理').click()
  await button('启动代理').waitFor()
  await toggle(true).click()
  await toggle(false).waitFor()
  await restart()
  await toggle(false).waitFor()
  await button('启动代理').click()
  await page.locator('.stop-btn:enabled').waitFor()
  assert.equal((await snapshot()).https.isEnabled, false)
  await toggle(false).click()
  await toggle(true).waitFor()
  await restart()
  await toggle(true).waitFor()
  assert.deepEqual((await snapshot()).https.activeSites, ['https://app0.test'])
  console.log('通过：重启、待机、三轮带扩展和 CONNECT 的启停、手动关闭 HTTPS。')
} finally {
  await app?.close()
  await rm(directory, { recursive: true, force: true })
}
