/**
 * 整机画面真机联调：帧率、触摸到画面变化的延迟、拖动轨迹和收尾。
 * 需要一台已授权 USB 调试、已解锁且装有 Chrome 的 Android 手机。
 * 只操作新开的本机测试页并在结束时关闭，不保存也不输出画面内容。
 * 用法：node test/phone-screen-desktop.mjs [主进程入口]，默认使用 out/ 的构建结果。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const adb = (...args) =>
  execFileSync('adb', args, { encoding: 'utf8', timeout: 8000, windowsHide: true }).trim()
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]

/** 按下变绿，抬起变白；滚动区另计。手指轨迹在抬起时一次报回。 */
const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>整机画面验收</title><style>body{margin:0;height:6000px;background:#fff}#pad{position:fixed;inset:0;touch-action:none;background:#fff}
#pad.scroll{display:none}#bar{position:fixed;left:0;top:0;width:12px;height:12px;background:#000}</style>
<div id="pad"></div><div id="bar"></div><script>
let track=[],clicks=0;const post=(body)=>fetch('/report',{method:'POST',body:JSON.stringify(body)})
pad.addEventListener('touchstart',e=>{track=[[e.touches[0].screenX,e.touches[0].screenY]];pad.style.background='#0c0'})
pad.addEventListener('touchmove',e=>{track.push([e.touches[0].screenX,e.touches[0].screenY])})
pad.addEventListener('touchend',()=>{pad.style.background='#fff';post({kind:'track',track,width:screen.width,height:screen.height})})
addEventListener('click',()=>post({kind:'click'}))
let n=0;(function move(){n=(n+2)%200;bar.style.transform='translateX('+n+'px)';requestAnimationFrame(move)})()
let timer;addEventListener('scroll',()=>{clearTimeout(timer);timer=setTimeout(()=>post({kind:'scroll',y:scrollY}),200)})
addEventListener('message',()=>{});new EventSource('/mode').onmessage=e=>{pad.className=e.data}</script>`
const reports = []
let modes
const origin = createServer((request, response) => {
  if (request.url === '/mode') {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    modes = response
    return response.write(': ok\n\n')
  }
  if (request.url === '/report') {
    let body = ''
    request.on('data', (data) => (body += data))
    return request.on('end', () => {
      reports.push(JSON.parse(body))
      response.end()
    })
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(html)
})
await new Promise((resolve) => origin.listen(0, '127.0.0.1', resolve))
const port = origin.address().port
const serial = adb('devices').match(/^(\S+)\tdevice$/m)?.[1]
assert.ok(serial, '没有可用的 USB 手机')
const phone = (...args) => adb('-s', serial, ...args)
const recorders = () => phone('shell', 'pgrep screenrecord || true').split(/\s+/).filter(Boolean)
const before = recorders()
const until = async (check, message) => {
  for (let i = 0; i < 60; i++) {
    const value = await check()
    if (value) return value
    await delay(100)
  }
  assert.fail(message)
}

const profile = await mkdtemp(join(tmpdir(), 'wavelock-screen-test-'))
phone('reverse', 'tcp:' + port, 'tcp:' + port)
const app = await electron.launch({
  executablePath: require('electron'),
  args: ['--user-data-dir=' + profile, process.argv[2] ?? '.'],
  timeout: 18000
})
try {
  const page = await app.firstWindow({ timeout: 12000 })
  page.setDefaultTimeout(8000)
  const url = 'http://localhost:' + port + '/'
  phone(
    'shell',
    'am',
    'start',
    '-n',
    'com.android.chrome/com.google.android.apps.chrome.Main',
    '-a',
    'android.intent.action.VIEW',
    '-d',
    "'" + url + "'"
  )
  await until(() => modes, '手机没有打开测试页')

  await page.evaluate(() => {
    window.__video = { bytes: 0, times: [] }
    window.wavelock.onUsb((event) => {
      if (event.type !== 'video') return
      window.__video.times.push(performance.now())
      window.__video.bytes += event.data.length
    })
  })
  await page.getByRole('button', { name: '手机调试' }).click()
  await page.getByRole('button', { name: '整机画面', exact: true }).click()
  const view = page.getByRole('img', { name: '手机实时画面' })
  await view.waitFor()
  await delay(500)

  const rate = await page.evaluate(async () => {
    const from = window.__video.times.length
    const bytes = window.__video.bytes
    const at = performance.now()
    await new Promise((resolve) => setTimeout(resolve, 4000))
    const seconds = (performance.now() - at) / 1000
    return {
      fps: (window.__video.times.length - from) / seconds,
      mbps: ((window.__video.bytes - bytes) * 8) / seconds / 1e6
    }
  })
  console.log('视频流', rate.fps.toFixed(0) + ' 帧/秒', rate.mbps.toFixed(1) + ' Mbps')
  assert.ok(rate.fps > 25, '帧率过低')

  const box = await view.boundingBox()
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y]
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas[aria-label="手机实时画面"]')
    window.__watch = (type, isGreen) =>
      new Promise((resolve, reject) => {
        canvas.addEventListener(
          type,
          () => {
            const start = performance.now()
            const look = () => {
              const [r, g, b] = canvas
                .getContext('2d')
                .getImageData(canvas.width * 0.5, canvas.height * 0.6, 1, 1).data
              const now = performance.now() - start
              if ((g > 120 && r < 90 && b < 90) === isGreen) resolve(now)
              else if (now > 3000) reject(new Error('画面没有变化'))
              else requestAnimationFrame(look)
            }
            look()
          },
          { once: true, capture: true }
        )
      })
  })
  const delays = []
  for (let i = 0; i < 10; i++) {
    await page.mouse.move(...at(0.3, 0.5))
    const green = page.evaluate(() => window.__watch('pointerdown', true))
    await delay(60)
    await page.mouse.down()
    delays.push(await green)
    const white = page.evaluate(() => window.__watch('pointerup', false))
    await delay(60)
    await page.mouse.up()
    delays.push(await white)
    await delay(60)
  }
  console.log(
    '触摸到画面变化',
    '中位 ' + median(delays).toFixed(0) + 'ms',
    '最长 ' + Math.max(...delays).toFixed(0) + 'ms'
  )
  assert.ok(median(delays) < 250, '触摸反馈过慢')

  reports.length = 0
  await page.mouse.move(...at(0.25, 0.4))
  await page.mouse.down()
  const started = Date.now()
  for (let i = 1; i <= 60; i++) {
    await page.mouse.move(...at(0.25 + (0.5 * i) / 60, 0.4 + (0.3 * i) / 60))
    await delay(8)
  }
  const spent = Date.now() - started
  await page.mouse.up()
  const { track, width, height } = await until(
    () => reports.find((r) => r.kind === 'track'),
    '没有收到拖动轨迹'
  )
  const [first, last] = [track[0], track.at(-1)]
  console.log('拖动', spent + 'ms 内手机收到', track.length - 1, '次移动')
  assert.ok(track.length > 15, '拖动不连续')
  for (const [point, x, y] of [
    [first, 0.25, 0.4],
    [last, 0.75, 0.7]
  ]) {
    assert.ok(Math.abs(point[0] / width - x) < 0.02, '横向位置偏差 ' + point[0] / width)
    assert.ok(Math.abs(point[1] / height - y) < 0.05, '纵向位置偏差 ' + point[1] / height)
  }

  modes.write('data: scroll\n\n')
  await delay(200)
  reports.length = 0
  await page.mouse.move(...at(0.5, 0.6))
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, 60)
    await delay(40)
  }
  const { y } = await until(() => reports.find((r) => r.kind === 'scroll'), '滚轮没有滚动手机页面')
  assert.ok(y > 100, '滚动距离过短 ' + y)
  await page.mouse.wheel(0, 1)
  await delay(500)
  assert.ok(!reports.some((r) => r.kind === 'click'), '滚轮被当成了点击')
  console.log('滚轮滚动', Math.round(y) + 'px，没有误触点击')

  const active = recorders().filter((pid) => !before.includes(pid))
  assert.equal(active.length, 1, '应只有一个录屏进程')
  await page.getByRole('button', { name: '网络请求' }).click()
  await until(() => !recorders().some((pid) => active.includes(pid)), '离开页面后录屏没有停止')
  await page.getByRole('button', { name: '手机调试' }).click()
  await view.waitFor()
  await until(() => recorders().some((pid) => !before.includes(pid)), '返回页面后画面没有恢复')
  console.log('离开页面停止录屏，返回后恢复。')
} finally {
  await app.close()
  await delay(300)
  const left = recorders().filter((pid) => !before.includes(pid))
  // 只关闭本次打开的测试页。
  const forward = phone('forward', 'tcp:0', 'localabstract:chrome_devtools_remote')
  try {
    const list = await (await fetch('http://127.0.0.1:' + forward + '/json/list')).json()
    for (const item of list)
      if (item.url === 'http://localhost:' + port + '/')
        await fetch('http://127.0.0.1:' + forward + '/json/close/' + item.id)
  } finally {
    phone('forward', '--remove', 'tcp:' + forward)
    phone('reverse', '--remove', 'tcp:' + port)
    origin.closeAllConnections()
    origin.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
  assert.deepEqual(left, [], '退出后手机上还有录屏进程')
}
console.log('整机画面真机联调通过。')
