/**
 * USB 真机与真实 stdio 客户端联调。需要一台已授权 USB 调试、已解锁且装有 Chrome 的 Android 手机。
 * 只新开一个本机测试页并在结束时关闭，不改手机上的代理设置，不输出手机上其他网页的信息。
 * 用法：node test/phone-desktop.mjs [主进程入口]，默认使用 out/ 的构建结果。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const adb = (...args) =>
  execFileSync('adb', args, { encoding: 'utf8', timeout: 8000, windowsHide: true }).trim()
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>真机验收</title><h1>真机验收</h1><button id="send" onclick="send()">提交</button><p id="out"></p>
<input id="name" maxlength="5" oninput="log.textContent='input '+this.value"><p id="log"></p>
<input id="locked" readonly value="固定"><input id="pw" type="password"><input id="day" type="date">
<select id="city"><option value="sh">上海</option><option value="bj">北京</option></select>
<label><input id="agree" type="checkbox">同意</label><textarea id="memo"></textarea>
<p id="pos"></p><div id="row" onscroll="pos.textContent=scrollX>=0&&this.scrollLeft>60?'已横滑':''" style="width:280px;overflow-x:auto;white-space:nowrap"><div style="width:1200px;height:60px;background:linear-gradient(90deg,#ccc,#333)"></div></div>
<button onclick="load('/api/user')">读取</button><button onclick="load('http://api.phone.test/user',{headers:{'x-a':'1'}})">跨站读取</button>
<p id="net"></p><p id="online"></p><iframe src="/frame" width="280" height="90"></iframe><div style="height:1800px"></div>
<button onclick="out.textContent='到底 '+event.isTrusted">底部按钮</button>
<script>console.log('query',location.search)
let count=0
async function load(url,init){const at=Date.now();net.textContent='';let text
try{const r=await fetch(url,init);text=r.status+' '+await r.text()}catch{text='失败'}
net.textContent=['第'+ ++count+'次',text,Date.now()-at>=800?'慢':'快',navigator.onLine?'在线':'离线'].join(' ')}
load('/api/user')
for(const type of ['offline','online'])addEventListener(type,()=>online.textContent='事件 '+type)
async function send(){const r=await fetch('/api/submit',{method:'POST',body:'from-phone'});out.textContent='status '+r.status
document.body.insertAdjacentHTML('beforeend','<div id="mask" style="position:fixed;inset:0;background:#0004" onclick="this.remove()">公告</div>')
setTimeout(()=>{throw new Error('phone-boom')})}</script>`
const origin = createServer((request, response) => {
  if (request.url === '/api/user') {
    response.writeHead(200, { 'content-type': 'application/json' })
    return response.end('{"name":"real"}')
  }
  if (request.url === '/api/submit') {
    response.writeHead(201, { 'content-type': 'application/json' })
    return request.resume().on('end', () => response.end('{"saved":true}'))
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(
    request.url === '/frame'
      ? '<meta charset="utf-8"><button onclick="this.textContent=\'已支付\'">支付</button>'
      : html
  )
})
// 与 Vite 在 Windows 上的默认行为一致，只监听 IPv6 回环地址
await new Promise((resolve) => origin.listen(0, '::1', resolve))
const port = origin.address().port
const serial = adb('devices').match(/^(\S+)\tdevice$/m)?.[1]
assert.ok(serial, '没有可用的 USB 手机')
// 正在运行的工作台可能也有端口转发，只核对本次新增的是否清理。
const forwards = adb('forward', '--list')
const reverses = adb('-s', serial, 'reverse', '--list')

const profile = await mkdtemp(join(tmpdir(), 'wavelock-phone-test-'))
const app = await electron.launch({
  executablePath: require('electron'),
  args: ['--user-data-dir=' + profile, process.argv[2] ?? '.'],
  timeout: 18000
})
const client = new Client({ name: 'wavelock-phone-check', version: '1.0.0' })
const page = await app.firstWindow({ timeout: 12000 })
page.setDefaultTimeout(8000)
const raw = async (name, input = {}) => {
  const response = await client.callTool({ name: 'wavelock_' + name, arguments: input })
  return { result: response.structuredContent, content: response.content }
}
const call = async (name, input = {}) => {
  const { result } = await raw(name, input)
  assert.ok(result.success, name + ' ' + result.code + ' ' + result.message)
  return result.data
}
const confirm = async (name, input, allowed) => {
  const pending = raw(name, input)
  const dialog = page.getByRole('dialog', { name: /Agent 请求/ })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: allowed ? '允许本次' : '取消' }).click()
  return (await pending).result
}
const until = async (check, message) => {
  for (let i = 0; i < 40; i++) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  assert.fail(message)
}
const shows = (text) =>
  until(async () => (await call('phone_snapshot')).text.includes(text), '页面未出现 ' + text)
let opened

try {
  const info = await page.evaluate(async () => (await window.wavelock.mcp({ kind: 'state' })).data)
  await client.connect(new StdioClientTransport(info.config))
  await page.getByRole('button', { name: 'Agent 接入' }).click()
  const panel = page.getByRole('dialog', { name: 'Agent 接入' })
  await panel.getByRole('button', { name: '可操作', exact: true }).click()
  await panel.getByRole('button', { name: '可操作', pressed: true, exact: true }).waitFor()
  await panel.getByRole('button', { name: '关闭弹窗' }).click()

  assert.ok((await call('phone_devices')).devices.some((item) => item.serial === serial && !item.connected))
  assert.equal((await raw('phone_pages', { serial })).result.code, 'PHONE_NOT_CONNECTED')
  assert.equal((await confirm('phone_connect', { serial }, false)).code, 'DENIED')
  assert.ok((await confirm('phone_connect', { serial }, true)).success)
  assert.ok((await call('phone_connect', { serial })).items)
  console.log('已验证手机发现、首次确认和同次接入免重复确认。')

  const url = 'http://localhost:' + port + '/?a=1&b=2'
  opened = await call('phone_navigate', { serial, url, newTab: true })
  assert.equal(opened.loaded, true)
  assert.equal(opened.url, url)
  assert.deepEqual(opened.sharedPorts, [port])
  await until(
    async () => (await call('phone_console')).items.some((item) => item.text === 'query ?a=1&b=2'),
    '控制台没有页面日志'
  )
  const snapshot = await call('phone_snapshot', { interactiveOnly: true })
  const ref = /button "提交" \[ref=(e\d+)\]/.exec(snapshot.text)?.[1]
  assert.ok(ref && snapshot.text.includes('支付'), '快照缺少按钮或 iframe 内容')
  console.log('已验证本机端口自动映射、新标签页、完整网址、控制台和页面结构。')

  await call('phone_tap', { ref })
  const { request } = await call('requests_wait', { search: '/api/submit', method: 'POST', source: 'usb' })
  assert.equal(request.status, 201)
  const detail = await call('request_detail', { id: request.id, body: 'both' })
  assert.match(detail.requestBody.text, /from-phone/)
  assert.match(detail.responseBody.text, /saved/)
  await until(
    async () =>
      (await call('phone_console', { level: 'error' })).items.some((item) => /phone-boom/.test(item.text)),
    '未捕获异常没有出现在控制台'
  )
  assert.equal((await raw('phone_tap', { ref })).result.code, 'COVERED')
  await call('phone_tap', { text: '公告' })
  await call('phone_tap', { text: '支付' })
  await shows('已支付')
  await call('phone_tap', { text: '底部按钮' })
  await shows('到底 true')
  console.log('已验证触摸点击、遮挡检查、iframe、滚动定位、请求正文和异常。')

  await call('phone_navigate', { serial })
  await shows('第1次 200 {"name":"real"} 快 在线')
  const mock = (input) => call('phone_mock_set', input)
  await mock({ url: '/api/user', status: 500, json: { error: 'db down' }, times: 1 })
  await call('phone_tap', { text: '读取' })
  await shows('第2次 500 {"error":"db down"}')
  const failed = (await call('requests_wait', { search: '/api/user', source: 'usb' })).request
  assert.equal(failed.status, 500)
  assert.match((await call('request_detail', { id: failed.id, body: 'both' })).responseBody.text, /db down/)
  assert.deepEqual((await call('phone_mock_list')).items, [])
  await call('phone_tap', { text: '读取' })
  await shows('第3次 200 {"name":"real"}')
  await mock({ url: 'api.phone.test/user', json: { from: 'mock' } })
  await call('phone_tap', { text: '跨站读取' })
  await shows('第4次 200 {"from":"mock"}')
  assert.equal((await call('phone_mock_clear')).removed, 1)
  console.log('已验证真机模拟报错、次数限制、恢复真实接口和跨站接口。')

  const slow = await mock({ url: '/api/user', delayMs: 800, times: 1 })
  assert.deepEqual([slow.reply, slow.status], ['real', undefined])
  await call('phone_tap', { text: '读取' })
  await shows('第5次 200 {"name":"real"} 慢')
  await mock({ url: '/api/user', failure: 'connectionReset' })
  await call('phone_navigate', { serial })
  await shows('第1次 失败 快 在线')
  assert.equal((await call('phone_mock_list')).items[0].hits, 1)
  await call('phone_mock_clear')
  const offline = await mock({ url: '*', failure: 'internetDisconnected' })
  await shows('事件 offline')
  await call('phone_tap', { text: '读取' })
  await shows('第2次 失败 快 离线')
  await call('phone_mock_clear', { id: offline.id })
  await shows('事件 online')
  await call('phone_tap', { text: '读取' })
  await shows('第3次 200 {"name":"real"} 快 在线')
  await mock({ url: '/api/user', status: 503 })
  console.log('已验证真机延迟真实接口、首屏请求失败、整页断网和恢复在线。')

  const fill = (selector, value) => call('phone_fill', { selector, value })
  assert.deepEqual(await fill('#name', '小明'), { filled: 'input', value: '小明', matches: true })
  await shows('input 小明')
  assert.deepEqual(await fill('#name', '123456789'), { filled: 'input', value: '12345', matches: false })
  assert.equal((await fill('#name', '')).value, '')
  assert.equal((await raw('phone_fill', { selector: '#locked', value: 'x' })).result.code, 'NOT_EDITABLE')
  assert.deepEqual(await fill('#pw', 'test-only'), { filled: 'input', matches: true })
  assert.equal((await fill('#day', '2026-01-31')).value, '2026-01-31')
  assert.equal((await raw('phone_fill', { selector: '#day', value: '明天' })).result.code, 'FILL_FAILED')
  assert.equal((await fill('#city', '北京')).value, 'bj')
  assert.equal((await fill('#agree', 'true')).checked, true)
  assert.equal((await fill('#agree', 'true')).checked, true)
  assert.match((await call('phone_snapshot')).text, /checkbox "同意".*checked/)
  assert.equal((await fill('#memo', '第一行\n第二行')).matches, true)
  console.log('已验证输入框、长度限制、只读、密码、日期、下拉框、复选框和多行文本。')

  await call('phone_swipe', { selector: '#row', dx: -120 })
  await shows('已横滑')
  await call('phone_navigate', { serial })
  await call('phone_navigate', { serial })
  // 刷新后浏览器可能恢复之前的滚动位置，用不足以触发滚动的移动读取起点
  const base = (await call('phone_swipe', { dx: -1 })).pageScroll.y
  const first = (await call('phone_swipe', { dy: -300 })).pageScroll.y
  assert.ok(first - base > 150 && first - base <= 320, '上滑距离异常：' + base + ' → ' + first)
  assert.ok((await call('phone_swipe', { dy: 200 })).pageScroll.y < first)
  assert.equal((await raw('phone_swipe', { dy: -5000 })).result.code, 'OUT_OF_VIEW')
  console.log('已验证横向滑动、页面滚动和越界拒绝。')

  await call('phone_tap', { selector: '#name' })
  // 等待手机软键盘完全弹出
  await new Promise((resolve) => setTimeout(resolve, 1500))
  await call('phone_tap', { text: '底部按钮' })
  await shows('到底 true')
  console.log('已验证软键盘弹出后仍能点击页面底部。')

  const shot = await raw('phone_screenshot', { inline: true })
  assert.equal(shot.content[0].type, 'image')
  assert.ok((await stat(shot.result.data.path)).size > 1000)
  assert.equal((await call('phone_navigate', { serial })).loaded, true)
  assert.equal((await call('phone_disconnect', { serial })).disconnected, true)
  assert.equal((await raw('phone_snapshot')).result.code, 'NOT_ATTACHED')
  assert.deepEqual((await call('phone_mock_list')).items, [])
  assert.equal(adb('forward', '--list'), forwards)
  assert.equal(adb('-s', serial, 'reverse', '--list'), reverses)
  console.log('已验证截图、刷新、断开后撤销授权和端口转发清理。')
} finally {
  await client.close().catch(() => undefined)
  await app.close()
  if (opened?.page) {
    const local = adb('-s', serial, 'forward', 'tcp:0', 'localabstract:chrome_devtools_remote')
    await fetch('http://127.0.0.1:' + local + '/json/close/' + opened.page).catch(() => undefined)
    adb('-s', serial, 'forward', '--remove', 'tcp:' + local)
  }
  origin.closeAllConnections()
  origin.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5 })
}
