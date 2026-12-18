/** 只在独立的 Chromium 临时数据目录中加载扩展，验证浏览器的真实代理设置与页面访问。 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const findBrowser = async () => {
  if (existsSync(chromium.executablePath())) return chromium.executablePath()
  const root = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'ms-playwright')
  if (!root || !existsSync(root)) return
  const available = (await readdir(root))
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort()
    .reverse()
  return available
    .map((name) => join(root, name, 'chrome-win64', 'chrome.exe'))
    .find((file) => existsSync(file))
}

/** 使用官方 Chromium 测试运行时，避免向用户的日常配置安装扩展。 */
const checkExtension = async ({ path, port, url, untrusted = false, sync }) => {
  const executablePath = await findBrowser()
  if (!executablePath) {
    console.warn('未检测到 Chromium 测试运行时，跳过浏览器扩展验收。')
    return
  }
  const browser = await chromium.launchPersistentContext('', {
    executablePath,
    headless: true,
    args: [
      '--disable-extensions-except=' + path,
      '--load-extension=' + path,
      '--disable-background-networking'
    ]
  })
  try {
    browser.setDefaultTimeout(8000)
    const worker = browser.serviceWorkers()[0] ?? (await browser.waitForEvent('serviceworker'))
    let popup = await browser.newPage()
    await popup.setViewportSize({ width: 324, height: 360 })
    await popup.goto('chrome-extension://' + new URL(worker.url()).hostname + '/popup.html')
    const getSetting = () =>
      popup.evaluate(() => new Promise((resolve) => chrome.proxy.settings.get({ incognito: false }, resolve)))
    const initial = await getSetting()
    await popup.getByText('未接入', { exact: true }).waitFor()
    const hint = popup.getByRole('tooltip')
    await popup.getByRole('button', { name: '接入说明' }).hover()
    await hint.waitFor()
    await popup.keyboard.press('Escape')
    await hint.waitFor({ state: 'hidden' })
    await popup.getByLabel('本机代理端口').fill('1e4')
    await popup.getByRole('button', { name: '按规则接入' }).click()
    await popup.getByRole('alert').filter({ hasText: '1024' }).waitFor()
    assert.deepEqual((await getSetting()).value, initial.value)
    await popup.getByLabel('本机代理端口').fill(String(port))
    if (untrusted) await popup.getByLabel('只接入 HTTPS 调试选中的站点').check()
    await popup.getByRole('button', { name: '按规则接入' }).click()
    await popup.getByText('自动同步中', { exact: true }).waitFor()
    const current = await getSetting()
    assert.equal(current.levelOfControl, 'controlled_by_this_extension')
    const pacPath = untrusted ? '/https.pac' : '/proxy.pac'
    assert(current.value.pacScript.url.startsWith('http://127.0.0.1:' + port + pacPath + '?v='))
    await popup.locator('.popup').screenshot({
      path: untrusted ? '.artifact/desktop/extension-https.png' : '.artifact/desktop/extension.png'
    })
    const probe = await browser.newPage()
    if (untrusted) {
      await assert.rejects(probe.goto(url), /ERR_CERT_AUTHORITY_INVALID/)
      console.log('未信任证书的临时 Chromium 已按扩展规则接入并拒绝该证书。')
    } else {
      const response = await probe.goto(url)
      assert.equal(response.status(), 200)
      assert.equal((await response.json()).url, '/preview/events?origin=extension')
    }
    if (sync) {
      const extensionUrl = popup.url()
      await popup.close()
      const currentUrl = () =>
        worker.evaluate(
          async () => (await chrome.proxy.settings.get({ incognito: false })).value.pacScript?.url
        )
      const changed = async (last) => {
        const deadline = Date.now() + 7000
        while (Date.now() < deadline) {
          const next = await currentUrl()
          if (next && next !== last) {
            assert.equal(new URL(next).pathname, pacPath)
            assert.equal(new URL(next).port, String(port))
            return next
          }
          await new Promise((resolve) => setTimeout(resolve, 80))
        }
        assert.fail('扩展未自动更新已接入的 PAC')
      }
      const before = await currentUrl()
      await sync.add()
      const after = await changed(before)
      const applied = await probe.goto(sync.url)
      assert.equal(applied.status(), 503)
      assert.equal((await applied.json()).message, '服务暂时不可用')
      await sync.remove()
      await changed(after)
      console.log('关闭扩展弹窗后增删规则，原标签页自动采用新域名，未手动刷新规则。')
      popup = await browser.newPage()
      await popup.goto(extensionUrl)
      await popup.getByText('自动同步中', { exact: true }).waitFor()
    }
    const manual = await getSetting()
    const refresh = popup.getByRole('button', { name: '手动刷新' })
    const apply = popup.getByRole('button', { name: '应用更改' })
    const scope = popup.getByLabel('只接入 HTTPS 调试选中的站点')
    const previousScope = await scope.isChecked()
    await scope.setChecked(!previousScope)
    await apply.waitFor()
    assert.deepEqual((await getSetting()).value, manual.value)
    await scope.setChecked(previousScope)
    await refresh.waitFor()
    await popup.getByLabel('本机代理端口').fill(String(port === 8899 ? 8900 : 8899))
    await apply.waitFor()
    await popup.getByLabel('本机代理端口').fill(String(port))
    await refresh.click()
    await popup.waitForFunction(async (previous) => {
      const config = await new Promise((resolve) => chrome.proxy.settings.get({ incognito: false }, resolve))
      return config.value.pacScript.url !== previous
    }, manual.value.pacScript.url)
    await popup.getByRole('button', { name: '断开并恢复' }).click()
    await popup.getByText('未接入', { exact: true }).waitFor()
    assert.deepEqual((await getSetting()).value, initial.value)
    console.log('浏览器扩展已验证，代理设置已恢复。')
  } finally {
    await browser.close()
  }
}

export { checkExtension }
