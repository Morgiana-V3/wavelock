/**
 * 检查手机上的浏览器或 App 是否信任调试证书。
 * 手机不允许电脑读取已安装的证书，所以让它打开一个检测页，看能不能访问用调试证书签发的 HTTPS 地址。
 * 用数据线时服务只监听电脑本机，再映射给手机。Wi-Fi 手机由配对后的代理服务提供检测页。
 */
import { randomBytes } from 'node:crypto'
import { createServer as createHttp, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createServer as createHttps, type Server as SecureServer } from 'node:https'
import { quoteShell } from './shell'

type CertResult = { app: string; status: 'trusted' | 'untrusted' | 'unknown'; at: number }
type CertCheck = { url: string; results: CertResult[] }
type Options = {
  runAdb: (args: string[]) => Promise<string>
  issue: () => Promise<{ cert: string; key: Buffer }>
}

const checkMs = 10 * 60_000

/** 多数浏览器的 UA 里也带 Chrome，具体品牌要排在前面。 */
const apps: [RegExp, string][] = [
  [/MicroMessenger/i, '微信'],
  [/Quark/i, '夸克'],
  [/MiuiBrowser/i, '小米浏览器'],
  [/HuaweiBrowser/i, '华为浏览器'],
  [/HeyTapBrowser/i, 'OPPO 浏览器'],
  [/VivoBrowser/i, 'vivo 浏览器'],
  [/SamsungBrowser/i, '三星浏览器'],
  [/MQQBrowser/i, 'QQ 浏览器'],
  [/\bQQ\//i, 'QQ'],
  [/UCBrowser/i, 'UC 浏览器'],
  [/Edg(?:A|iOS)?\//i, 'Edge'],
  [/Firefox|FxiOS/i, 'Firefox'],
  [/; wv\)/i, 'App 内网页'],
  [/Chrome|CriOS/i, 'Chrome'],
  [/(?:iPhone|iPad|Macintosh).*Version\/[\d.]+.*Safari\//i, 'Safari'],
  [/iPhone|iPad/i, 'App 内网页']
]
const getAppName = (agent: string) => apps.find(([pattern]) => pattern.test(agent))?.[1] ?? '其他 App'

const page = (secureUrl: string) => `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>WAVELOCK 证书检查</title>
<style>body{font:17px/1.7 system-ui,sans-serif;padding:20vh 24px 0;text-align:center}h1{font-size:22px}</style>
<h1 id="title">正在检查证书…</h1><p id="text"></p>
<script>
(function () {
  var id = Math.random().toString(36).slice(2)
  var isApple = /iPhone|iPad|Macintosh/.test(navigator.userAgent)
  var show = function (status) {
    var view = {
      trusted: ['证书已生效', '当前 App 信任 WAVELOCK 的证书。'],
      untrusted: ['证书未生效', '当前 App 不信任 WAVELOCK 的证书。' + (isApple ? '安装描述文件后，还要在「设置 → 通用 → 关于本机 → 证书信任设置」里打开 WAVELOCK Dev 的开关。' : '请确认已安装；刚装好时要彻底关闭 App 再打开。有些 App 不接受自行安装的证书。')],
      unknown: ['没有查到结果', '请确认手机和电脑仍然连接，再回到 WAVELOCK 重新检查。']
    }[status]
    document.getElementById('title').textContent = view[0]
    document.getElementById('text').textContent = view[1]
  }
  var report = function () {
    fetch(location.pathname + '/result?id=' + id, { method: 'POST' })
      .then(function (res) { return res.text() })
      .then(show, function () { show('unknown') })
  }
  fetch('${secureUrl}?id=' + id, { cache: 'no-store' }).then(report, report)
})()
</script></html>`

const listen = (server: Server | SecureServer) =>
  new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port))
    server.unref()
  })

/** 检测页和 HTTPS 探测地址。以电脑真正收到 HTTPS 请求为准，两种连接方式共用。 */
const createProbe = (identity: { cert: string; key: Buffer }, path: string) => {
  const passed = new Set<string>()
  const results: CertResult[] = []
  let attempts = 0
  const secure = createHttps({ cert: identity.cert, key: identity.key }, (request, response) => {
    const id = new URL(request.url ?? '/', 'https://localhost').searchParams.get('id')
    if (id && passed.size < 1000) passed.add(id)
    response.writeHead(204, { 'access-control-allow-origin': '*', 'cache-control': 'no-store' }).end()
  })
  identity.key.fill(0)
  secure.on('connection', () => attempts++)

  /** 不是检测页的请求返回 false，由调用方继续处理。 */
  const handle = (request: IncomingMessage, response: ServerResponse, secureUrl: string) => {
    const url = URL.parse(request.url ?? '/', 'http://localhost')
    if (request.method === 'GET' && url?.pathname === path) {
      attempts = 0
      response
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        .end(page(secureUrl))
      return true
    }
    if (request.method !== 'POST' || url?.pathname !== path + '/result') return false
    const app = getAppName(request.headers['user-agent'] ?? '')
    // 连接到了却没有请求，说明手机拒绝了证书。
    const isPassed = passed.has(url.searchParams.get('id') ?? '')
    const status = isPassed ? 'trusted' : attempts ? 'untrusted' : 'unknown'
    const others = results.filter((item) => item.app !== app).slice(0, 9)
    results.splice(0, results.length, { app, status, at: Date.now() }, ...others)
    response.writeHead(200, { 'content-type': 'text/plain' }).end(status)
    return true
  }
  return { secure, handle, results }
}

const createCertCheck = ({ runAdb, issue }: Options) => {
  let current: { check: CertCheck; close: () => Promise<void> } | undefined

  const stop = async () => {
    const last = current
    current = undefined
    await last?.close()
  }

  /** 启动检测并打开检测页。不指定浏览器时用手机的默认浏览器。 */
  const start = async (serial: string, browser?: string): Promise<CertCheck> => {
    await stop()
    const identity = await issue()
    const token = randomBytes(8).toString('hex')
    const { secure, handle, results } = createProbe(identity, '/' + token)
    const ports: string[] = []
    let secureUrl = ''
    const check: CertCheck = { url: '', results }
    const plain = createHttp((request, response) => {
      if (!handle(request, response, secureUrl)) response.writeHead(404).end()
    })

    const timer = setTimeout(() => void stop(), checkMs)
    timer.unref()
    const close = async () => {
      clearTimeout(timer)
      for (const server of [secure, plain]) {
        server.close()
        server.closeAllConnections()
      }
      await Promise.all(
        ports.map((port) =>
          runAdb(['-s', serial, 'reverse', '--remove', 'tcp:' + port]).catch(() => undefined)
        )
      )
    }
    /**
     * 手机端口和电脑端口保持一致，不能用 tcp:0 自动分配。
     * adb 按手机端口登记映射，两条 tcp:0 会互相覆盖，手机一连接 adb 就会崩溃并断开 USB。
     */
    const share = async (server: Server | SecureServer) => {
      const port = String(await listen(server))
      await runAdb(['-s', serial, 'reverse', '--no-rebind', 'tcp:' + port, 'tcp:' + port])
      ports.push(port)
      return port
    }

    try {
      secureUrl = `https://127.0.0.1:${await share(secure)}/`
      check.url = `http://127.0.0.1:${await share(plain)}/${token}`
      await runAdb([
        ...['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW'],
        ...['-d', quoteShell(check.url), ...(browser ? ['-p', browser] : [])]
      ])
    } catch (error) {
      await close()
      throw error
    }
    current = { check, close }
    return check
  }

  return {
    start,
    stop,
    get state() {
      return current?.check
    },
    get isActive() {
      return Boolean(current)
    }
  }
}

export type { CertCheck, CertResult }
export { createCertCheck, createProbe, getAppName }
