/** 独立开发窗口与真实 stdio 客户端联调。使用临时配置和随机端口，不修改用户的系统代理、证书或规则。 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect } from 'node:net'
import { WebSocket, WebSocketServer } from 'ws'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, get } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const profile = await mkdtemp(join(tmpdir(), 'wavelock-agent-test-'))
const app = await electron.launch({
  executablePath: require('electron'),
  args: ['--user-data-dir=' + profile, '--disable-backgrounding-occluded-windows', '.'],
  timeout: 18000
})
const client = new Client({ name: 'wavelock-check', version: '1.0.0' })
const origin = createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'application/json', trailer: 'x-request-id, x-extra' })
  response.addTrailers({ 'x-request-id': 'mcp-42', 'x-extra': 'secret-value' })
  response.end('{"hello":"本机","password":"secret-value"}')
})
const page = await app.firstWindow({ timeout: 12000 })
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
page.setDefaultTimeout(5500)
const button = (name) => page.getByRole('button', { name, exact: true })
const panel = page.getByRole('dialog', { name: 'Agent 接入' })
const editor = page.getByRole('textbox', { name: '规则文本' })
const shot = (name) =>
  page.screenshot({ path: '.artifact/desktop/' + name + '.png', scale: 'css', animations: 'disabled' })
const raw = async (name, input = {}) => {
  const response = await client.callTool({ name: 'wavelock_' + name, arguments: input })
  const result = response.structuredContent
  assert.ok(result, JSON.stringify(response.content).slice(0, 200))
  assert.equal(response.isError, !result.success)
  return result
}
const call = async (name, input = {}) => {
  const result = await raw(name, input)
  assert.ok(result.success, name + ' ' + JSON.stringify(result).slice(0, 300))
  return result.data
}
const authorize = async (mode) => {
  if (!(await panel.isVisible())) await button('Agent 接入').click()
  await panel.getByRole('button', { name: mode, exact: true }).click()
  await panel.getByRole('button', { name: mode, pressed: true, exact: true }).waitFor()
}
const closePanel = () => panel.getByRole('button', { name: '关闭弹窗' }).click()
const confirm = async (name, input, allowed) => {
  const pending = raw(name, input)
  const dialog = page.getByRole('dialog', { name: /Agent 请求/ })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: allowed ? '允许本次' : '取消' }).click()
  const result = await pending
  if (!allowed) assert.equal(result.code, 'DENIED')
  else assert.ok(result.success, name + ' ' + JSON.stringify(result))
  return result.data
}
const version = ({ profileId, revision }) => ({ profileId, revision })
const send = (port) =>
  new Promise((resolve, reject) => {
    const req = get(
      {
        hostname: '127.0.0.1',
        port,
        path: 'http://local.test/api/info?token=private-query',
        headers: { host: 'local.test', Authorization: 'Bearer private-auth' },
        agent: false
      },
      (res) => {
        let text = ''
        res.on('data', (chunk) => (text += chunk))
        res.on('end', () => resolve(text))
        res.on('error', reject)
      }
    )
    req.on('error', reject)
    req.setTimeout(4000, () => req.destroy(new Error('代理超时')))
  })
try {
  await editor.waitFor()
  const info = await page.evaluate(async () => (await window.wavelock.mcp({ kind: 'state' })).data)
  assert.equal(info.mode, 'off')
  assert.equal(info.config.args[1], join(profile, 'mcp-session.json'))
  await client.connect(new StdioClientTransport(info.config))
  const { tools } = await client.listTools()
  assert.equal(tools.length, info.counts.total)
  assert.equal(new Set(tools.map((item) => item.name)).size, tools.length)
  assert.ok(tools.every((item) => item.inputSchema.type === 'object' && item.name.startsWith('wavelock_')))
  assert.equal((await raw('status')).code, 'OFFLINE')
  await authorize('只读')
  const session = JSON.parse(await readFile(info.config.args[1], 'utf8'))
  assert.ok(!JSON.stringify(info).includes(session.token))
  await panel.getByRole('button', { name: 'JSON' }).click()
  assert.deepEqual(JSON.parse(await panel.locator('.code').textContent()).mcpServers.wavelock, info.config)
  await panel.getByRole('button', { name: 'Codex' }).click()
  assert.match(await panel.locator('.code').textContent(), /^codex mcp add wavelock /)
  await closePanel()
  const state = await call('status')
  assert.equal(state.view.panel, 'rules')
  assert.equal((await call('debug_status')).stage, 'off')
  assert.equal((await raw('breakpoint', { stage: 'request', match: '/api' })).code, 'READ_ONLY')
  assert.equal((await raw('proxy_start', { automatic: true })).code, 'READ_ONLY')
  assert.equal(
    (await raw('frame_flow', { id: crypto.randomUUID(), direction: 'send', mode: 'pause' })).code,
    'READ_ONLY'
  )
  assert.equal((await raw('requests_clear')).code, 'READ_ONLY')
  await confirm('rules_text', {}, false)
  console.log('已验证 ' + tools.length + ' 项工具发现、默认关闭、只读限制、原文拒绝与配置。')
  await authorize('可操作')
  assert.notEqual(JSON.parse(await readFile(info.config.args[1], 'utf8')).token, session.token)
  await shot('agent-access')
  await closePanel()
  origin.listen(0, '127.0.0.1')
  await once(origin, 'listening')
  const line =
    'local.test/ 127.0.0.1:' + origin.address().port + ' enable://proxyHost excludeFilter://*/shared/*'
  const first = await call('rules')
  assert.equal((await call('rules_preview', { text: line })).total, 1)
  assert.equal((await call('rules')).total, 0)
  const edited = await call('rules_write', { ...version(first), mode: 'append', text: line })
  const list = await call('rules')
  const id = list.items[0].id
  assert.equal(edited.revision, list.revision)
  assert.equal(
    (await raw('rules_write', { ...version(first), mode: 'append', text: line })).code,
    'STALE_RULES'
  )
  assert.equal(
    (await raw('rules_write', { ...version(list), mode: 'append', text: 'not-a-rule' })).code,
    'INVALID_RULES'
  )
  assert.equal((await call('inspect', { url: 'http://local.test/api' })).hits[0].ruleId, id)
  await call('navigate', { panel: 'editRule', ruleId: id })
  const edit = page.getByRole('dialog', { name: '编辑规则' })
  await edit.waitFor()
  assert.deepEqual(await edit.locator('.field .label').allTextContents(), [
    '匹配地址',
    '目标地址',
    '代理选项',
    '排除路径'
  ])
  assert.equal((await raw('rule_enabled', { ...version(list), id, enabled: false })).code, 'BUSY')
  await shot('agent-rule')
  await edit.getByRole('button', { name: '取消' }).click()
  const disabled = await call('rule_enabled', { ...version(list), id, enabled: false })
  assert.equal((await confirm('rules_text', {}, true)).text, '# ' + line)
  await call('rule_enabled', { ...version(disabled), id, enabled: true })
  await call('navigate', { panel: 'rules', ruleId: id, view: 'list' })
  assert.equal((await call('status')).view.view, 'list')
  await call('navigate', { panel: 'rules', view: 'split' })
  await editor.focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  assert.equal((await raw('profile_create', { name: '不应创建' })).code, 'DIRTY')
  await page.keyboard.press('Control+z')
  assert.equal(await editor.innerText(), line)
  console.log('已验证规则预览、匹配、编辑弹窗、版本冲突、草稿保护与注释开关。')
  const started = await call('proxy_start', { automatic: true })
  assert.equal(started.proxy.isRunning, true)
  assert.match(await send(started.proxy.port), /本机/)
  const result = await call('requests', { search: 'local.test', ruleId: id, status: 200 })
  assert.equal(result.total, 1)
  const requestId = result.items[0].id
  const detail = await call('request_detail', { id: requestId, body: 'both' })
  assert.match(detail.responseBody.text, /本机/)
  assert.deepEqual(detail.responseTrailers, { 'x-request-id': 'mcp-42', 'x-extra': 'secret-value' })
  assert.match(detail.request.url, /token=private-query/)
  assert.equal(detail.requestHeaders.authorization, 'Bearer private-auth')
  assert.match(detail.responseBody.text, /secret-value/)
  assert.equal((await call('request_detail', { id: requestId })).responseBody, undefined)
  const located = await call('navigate', { panel: 'network', requestId, ruleId: id, search: 'info' })
  assert.equal(located.view.requestId, requestId)
  await page.locator('.request-item.is-active').waitFor()
  assert.equal((await call('recording', { paused: true })).recording.paused, true)
  await confirm('requests_clear', {}, false)
  assert.equal((await call('requests')).total, 1)
  await confirm('requests_clear', {}, true)
  assert.equal((await call('requests')).total, 0)
  await call('recording', { paused: false })
  const sent = await confirm(
    'compose',
    { url: 'http://local.test/api/test', method: 'GET', headers: {}, body: '' },
    true
  )
  assert.equal(sent.status, 200)
  assert.ok(sent.data.includes('secret-value'))
  assert.equal((await call('frames', { id: sent.id })).total, 0)
  const har = await confirm('har_export', { ids: [sent.id] }, true)
  assert.equal(JSON.parse(har.data).log.entries.length, 1)
  assert.equal((await confirm('har_import', { data: har.data }, true)).count, 1)
  assert.equal((await confirm('replay', { id: sent.id }, true)).status, 200)
  await confirm('breakpoint', { stage: 'request', match: '/api/info' }, true)
  const waiting = send(started.proxy.port)
  let pending = []
  for (let i = 0; i < 20 && !pending.length; i++) {
    pending = (await call('debug_status')).pending
    if (!pending.length) await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(pending.length, 1)
  await confirm('resume', { id: pending[0].id, abort: false }, true)
  assert.match(await waiting, /本机/)
  await confirm('breakpoint', { stage: 'off', match: '' }, true)
  await confirm('phone_proxy', {}, false)
  const ws = new WebSocketServer({ server: origin })
  const connected = once(ws, 'connection')
  const socket = new WebSocket('ws://local.test/info', {
    createConnection: () => connect(started.proxy.port, '127.0.0.1'),
    finishRequest(req) {
      req.path = 'ws://local.test/info'
      req.end()
    }
  })
  try {
    await once(socket, 'open')
    const [peer] = await connected
    const row = (await call('requests', { status: 101 })).items[0]
    const pause = { id: row.id, direction: 'receive', mode: 'pause' }
    await confirm('frame_flow', pause, false)
    assert.equal((await call('frames', { id: row.id })).flow.receive, 'pass')
    assert.equal((await confirm('frame_flow', pause, true)).flow.receive, 'pause')
    await call('navigate', { panel: 'network', requestId: row.id })
    await page.locator('.request-item.is-active').click({ button: 'right' })
    await page.getByText('查看消息帧', { exact: true }).click()
    await button('暂停刷新').click()
    const message = once(socket, 'message')
    peer.send('single')
    await button('放行一条').click()
    assert.equal((await message)[0].toString(), 'single')
    await page.getByLabel('接收模式').selectOption('pass')
    await button('继续刷新').click()
    await page.getByText('single', { exact: true }).waitFor()
    assert.equal((await call('frames', { id: row.id })).flow.receive, 'pass')
    await button('关闭弹窗').last().click()
  } finally {
    socket.terminate()
    ws.close()
  }
  await confirm('requests_clear', {}, true)
  console.log('已验证网络工具 MCP 权限、构造与重放、消息帧、断点、HAR 往返和手机代理拒绝。')
  await confirm('proxy_stop', {}, true)
  assert.equal((await call('status')).proxy.isRunning, false)
  console.log('已验证回环转发、请求定位、完整正文、暂停记录和敏感操作确认。')
  await call('profile_create', { name: '临时环境', copyCurrent: true })
  const next = await call('profiles')
  assert.equal(next.profiles.length, 2)
  await call('profile_rename', { id: next.profileId, name: '副本' })
  await call('profile_select', { id: state.profileId })
  await confirm('profile_delete', { id: next.profileId }, true)
  assert.equal((await call('profiles')).profiles.length, 1)
  await confirm('browser_open', {}, true)
  assert.equal((await call('status')).target.isDemo, true)
  assert.equal((await call('status')).view.panel, 'network')
  await call('browser_control', { action: 'reload' })
  await call('navigate', { panel: 'mobile' })
  await page.getByRole('dialog', { name: '手机调试' }).waitFor()
  await page.getByRole('dialog', { name: '手机调试' }).getByRole('button', { name: '关闭弹窗' }).click()
  assert.equal((await call('mobile_status')).mobile, null)
  await confirm('browser_stop', {}, true)
  assert.equal((await call('status')).target, null)
  await call('navigate', { panel: 'rules' })
  const active = await call('rules')
  await confirm('rules_write', { ...version(active), mode: 'replaceAll', text: '# 仅备注\n' + line }, true)
  const blocks = await call('rules')
  await confirm('rule_delete', { ...version(blocks), id: blocks.items[0].id }, true)
  assert.equal((await call('rules')).total, 0)
  assert.equal((await confirm('rules_text', {}, true)).text, '# 仅备注')
  await authorize('关闭')
  assert.equal((await raw('status')).code, 'OFFLINE')
  await assert.rejects(readFile(info.config.args[1]), { code: 'ENOENT' })
  assert.deepEqual(errors, [])
  console.log('已验证环境管理、即时撤权和会话文件清理。')
} catch (error) {
  console.error(errors)
  await shot('agent-error').catch(() => undefined)
  throw error
} finally {
  origin.close()
  await client.close()
  await app.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 3 })
}
