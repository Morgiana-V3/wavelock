/** 调试浏览器与真实 stdio 客户端联调：临时规则、代理转发、页面操作、请求等待、模拟响应和确认。使用临时配置，需要本机安装 Chrome 或 Edge。 */
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { chromium, _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const profile = await mkdtemp(join(tmpdir(), 'wavelock-managed-test-'))
const html = `<!doctype html><meta charset="utf-8"><title>托管验收</title>
<h1>报名表</h1>
<input id="email" placeholder="邮箱">
<button onclick="submitForm()">提交</button>
<div id="mask" style="position:fixed;inset:0;background:#0004" onclick="this.remove()">公告</div>
<p id="out"></p>
<script>
console.log('ready', 'token=page-secret')
async function submitForm() {
  try {
    const r = await fetch('/api/submit', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: document.getElementById('email').value }) })
    document.getElementById('out').textContent = 'status ' + r.status + ' ' + await r.text()
  } catch (error) { document.getElementById('out').textContent = 'failed ' + error.message }
}
</script>`
const origin = createServer((request, response) => {
  if (request.url === '/api/submit') {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      response.writeHead(201, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ saved: JSON.parse(body) }))
    })
    return
  }
  if (request.url.startsWith('/boom.js')) {
    response.writeHead(200, { 'content-type': 'text/javascript' })
    return response.end('\nthrow new Error("own-boom")')
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(html)
})
await new Promise((resolve) => origin.listen(0, '127.0.0.1', resolve))
const port = origin.address().port

const app = await electron.launch({
  executablePath: require('electron'),
  args: ['--user-data-dir=' + profile, '--disable-backgrounding-occluded-windows', '.'],
  timeout: 18000
})
const client = new Client({ name: 'wavelock-managed-check', version: '1.0.0' })
const page = await app.firstWindow({ timeout: 12000 })
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
page.setDefaultTimeout(8000)
const panel = page.getByRole('dialog', { name: 'Agent 接入' })
const raw = async (name, input = {}) => {
  const response = await client.callTool({ name: 'wavelock_' + name, arguments: input })
  const result = response.structuredContent
  assert.ok(result, JSON.stringify(response.content).slice(0, 200))
  return { result, response }
}
const call = async (name, input = {}) => {
  const { result } = await raw(name, input)
  assert.ok(result.success, name + ' ' + JSON.stringify(result).slice(0, 400))
  return result.data
}
const confirm = async (name, input, allowed) => {
  const pending = raw(name, input)
  const dialog = page.getByRole('dialog', { name: /Agent 请求/ })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: allowed ? '允许本次' : '取消' }).click()
  const { result } = await pending
  if (!allowed) assert.equal(result.code, 'DENIED')
  else assert.ok(result.success, name + ' ' + JSON.stringify(result))
  return result.data
}
const out = async () =>
  JSON.parse((await confirm('page_eval', { expression: 'out.textContent' }, true)).value)

try {
  await page.getByRole('textbox', { name: '规则文本' }).waitFor()
  const info = await page.evaluate(async () => (await window.wavelock.mcp({ kind: 'state' })).data)
  await client.connect(new StdioClientTransport(info.config))
  await page.getByRole('button', { name: 'Agent 接入' }).click()
  await panel.getByRole('button', { name: '可操作', exact: true }).click()
  await panel.getByRole('button', { name: '可操作', pressed: true, exact: true }).waitFor()
  await panel.getByRole('button', { name: '关闭弹窗' }).click()

  // 默认端口可能被本机正在运行的 WAVELOCK 占用，换成空闲端口再验证侧栏自动启动代理。
  const free = createServer()
  await new Promise((resolve) => free.listen(0, '127.0.0.1', resolve))
  const freePort = free.address().port
  await new Promise((resolve) => free.close(resolve))
  const configured = await page.evaluate(
    (value) => window.wavelock.run({ kind: 'configure', port: value, isRecordingAll: false }),
    freePort
  )
  assert.ok(configured.success, JSON.stringify(configured))
  await page.getByRole('button', { name: '调试浏览器', exact: true }).click()
  await page.locator('#browser-url').waitFor({ timeout: 20000 })
  const opened = await call('browser_status')
  assert.equal(opened.profile, 'default')
  assert.ok(opened.proxyPort > 0)
  assert.equal(opened.pages.length, 1)
  assert.doesNotMatch(opened.pages[0].url, /^about:blank/)
  assert.equal((await call('requests', { source: 'managed' })).items.length, 0)
  // 切到其他页面不影响运行中的内置浏览器，从侧栏切回即可继续使用
  await page.getByRole('button', { name: '代理规则', exact: true }).click()
  await page.locator('#browser-url').waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '调试浏览器', exact: true }).click()
  await page.locator('#browser-url').waitFor({ timeout: 10000 })
  assert.equal((await call('browser_status')).pages.length, 1)
  await page.getByRole('button', { name: '关闭调试浏览器' }).click()
  await page.getByRole('button', { name: '代理规则', exact: true }).click()
  await page.getByRole('button', { name: '调试浏览器', exact: true, disabled: false }).waitFor()
  assert.equal((await call('browser_status')).running, false)
  console.log('已验证侧栏打开内置浏览器自动启动代理、全屏内嵌视图、显示与关闭。')

  await call('proxy_start', { automatic: true })
  const before = await call('rules')
  const override = await call('rules_override', { text: 'app.managed.test 127.0.0.1:' + port, label: '验收' })
  assert.equal(override.rules.length, 1)
  const status = await call('status')
  assert.equal(status.overrides, 1)
  assert.equal(status.revision, before.revision)
  await page.getByRole('status').getByText('临时规则 1 段').waitFor()
  console.log('已验证临时规则生效且不改变环境版本。')

  // 用独立的 Chrome 代表用户自己的浏览器，只通过代理接入。
  const site = await call('rules_override', { text: 'site.managed.test 127.0.0.1:' + port + ' log://agent' })
  assert.equal((await call('site_console')).page, null)
  const own = await chromium.launch({
    channel: 'chrome',
    proxy: { server: 'http://127.0.0.1:' + status.proxy.port }
  })
  try {
    const tab = await own.newPage()
    await tab.goto('http://site.managed.test/')
    await tab.evaluate(async () => {
      console.warn('own-browser', { step: 2 })
      const script = document.createElement('script')
      script.src = '/boom.js?key=hidden'
      const frame = document.createElement('iframe')
      frame.src = '/frame'
      document.body.append(script, frame)
      await new Promise((resolve) => (frame.onload = resolve))
    })
    let seen
    for (let i = 0; i < 30 && seen?.pages.length !== 2; i++) {
      await tab.waitForTimeout(200)
      seen = await call('site_console')
    }
    assert.ok(
      seen.items.some(
        (item) =>
          item.level === 'error' &&
          /own-boom \(http:\/\/site\.managed\.test\/boom\.js:2:\d+\)$/.test(item.text)
      )
    )
    assert.ok(seen.items.some((item) => item.text.startsWith('ready')))
    const current = seen.pages.find((item) => item.id === seen.page)
    assert.equal(current.origin + current.path, 'http://site.managed.test/')
    assert.equal(current.frame, false)
    // 内嵌框架单独列出，不会抢走默认页面
    assert.ok(seen.pages.some((item) => item.frame === true))
    const warned = await call('site_console', { id: seen.page, level: 'warn' })
    assert.deepEqual(
      warned.items.map((item) => item.text),
      ['own-browser {"step":2}']
    )
    const seenRequest = await call('requests_wait', { search: 'site.managed.test/', source: 'proxy' })
    assert.equal(seenRequest.request.status, 200)
  } finally {
    await own.close()
  }
  await call('rules_override_clear', { id: site.id })
  console.log('已验证读取用户浏览器的控制台和请求。')

  const launched = await call('browser_launch', { profile: 'acceptance', url: 'http://app.managed.test/' })
  assert.equal(launched.running, true)
  assert.ok(launched.proxyPort > 0)
  assert.equal((await call('browser_status')).profile, 'acceptance')
  const snapshot = await call('page_snapshot', { interactiveOnly: true })
  const ref = /button "提交" \[ref=(e\d+)\]/.exec(snapshot.text)?.[1]
  assert.ok(ref, snapshot.text)
  assert.equal((await raw('page_click', { ref })).result.code, 'COVERED')
  await call('page_click', { text: '公告' })
  await call('page_fill', { selector: '#email', value: 'agent@example.test' })
  await call('page_click', { ref })
  const submitted = await call('requests_wait', { search: '/api/submit', method: 'POST', source: 'managed' })
  assert.equal(submitted.request.status, 201)
  const proxied = await call('requests_wait', { search: 'app.managed.test/api/submit', source: 'proxy' })
  assert.equal(proxied.request.status, 201)
  const detail = await call('request_detail', { id: submitted.request.id, body: 'both' })
  assert.match(detail.requestBody.text, /agent@example\.test/)
  await call('page_wait', { text: 'status 201' })
  console.log('已验证调试浏览器经代理访问、遮挡检查、填写点击和请求等待。')

  const mock = await call('mock_set', {
    url: '/api/submit',
    method: 'POST',
    status: 503,
    json: { code: 7 },
    times: 1
  })
  await call('page_click', { ref })
  await call('page_wait', { text: 'status 503' })
  assert.equal((await call('mock_list')).items.length, 0)
  await call('mock_set', { url: '/api/submit', failure: 'connectionReset', label: '断开' })
  await call('page_click', { ref })
  await call('page_wait', { text: 'failed' })
  assert.match(await out(), /^failed/)
  assert.equal((await call('mock_clear', {})).removed, 1)
  await confirm('page_eval', { expression: 'document.cookie' }, false)
  const logs = await call('page_console', { level: 'all' })
  assert.ok(logs.items.some((item) => item.text.startsWith('ready')))
  assert.ok(logs.items.some((item) => item.text.includes('page-secret')))
  const failed = (await call('requests', { source: 'managed', errorsOnly: true })).items
  assert.ok(failed.some((item) => item.status === 503))
  assert.ok(failed.some((item) => item.status === 0))
  assert.ok(mock.id)
  console.log('已验证模拟状态码、断网、控制台完整记录和脚本确认。')

  const { response } = await raw('page_screenshot', { selector: 'h1', inline: true })
  assert.equal(response.content[0].type, 'image')
  const shot = JSON.parse(response.content[1].text).data
  assert.ok((await stat(shot.path)).size > 100)
  assert.equal(shot.image, undefined)
  const tabs = await call('page_tabs', { action: 'new', url: 'http://app.managed.test/?tab=2' })
  assert.equal(tabs.pages.length, 2)
  assert.ok((await call('page_cookies', {})).total >= 0)
  assert.equal((await call('browser_close')).closed, true)
  assert.equal((await call('browser_status')).running, false)
  assert.ok((await call('browser_profiles')).items.some((item) => item.name === 'acceptance'))
  await confirm('browser_profile_clear', { profile: 'acceptance' }, true)
  assert.equal((await call('rules_override_clear', {})).removed, 1)
  assert.equal((await call('status')).overrides, 0)
  await page.getByText('临时规则 1 段').waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
  console.log('已验证截图内联、标签页、关闭浏览器、清除资料和撤销临时规则。')
} catch (error) {
  console.error(errors)
  console.error(
    (
      await page
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(0, 1500)
  )
  throw error
} finally {
  await raw('browser_close').catch(() => undefined)
  origin.close()
  await client.close()
  await app.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5 })
}
