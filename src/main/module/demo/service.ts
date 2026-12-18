/** 用真实的回环请求演示同源资源、接口和错误响应，不依赖外部站点。 */
import { readFile } from 'node:fs/promises'
import iconPath from '@/assets/image/logo--wave.png?asset'
import { runtime } from '@/config/runtime'
import { server } from '@/main/lib/server'
import page from './radio.html?raw'
import style from './radio.css?raw'
import script from './radio.js?raw'

/** 启动仅当前会话可用的本地示例站。 */
const openDemo = async () => {
  const logo = await readFile(iconPath)
  const files = new Map<string, [string, string | Buffer]>([
    ['/', ['text/html; charset=utf-8', page]],
    ['/radio.css', ['text/css; charset=utf-8', style]],
    ['/radio.js', ['text/javascript; charset=utf-8', script]],
    ['/wave.png', ['image/png', logo]]
  ])
  let likes = 7
  const demo = await server.listen(runtime.loopback, (request, response) => {
    if (request.headers.host !== new URL(demo.origin).host) {
      response.writeHead(403).end()
      return
    }
    const parsed = URL.parse(request.url ?? '/', demo.origin)
    if (!parsed || parsed.origin !== demo.origin) {
      response.writeHead(400).end()
      return
    }
    const path = parsed.pathname
    const item = files.get(path)
    response.setHeader('cache-control', 'no-store')
    response.setHeader('content-security-policy', "default-src 'self'; frame-ancestors 'none'")
    if (item) {
      response.writeHead(200, { 'content-type': item[0] }).end(item[1])
      return
    }

    const send = (status: number, content: unknown) => {
      response
        .writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
        .end(JSON.stringify(content))
    }
    if (path === '/api/program')
      return send(200, { title: '午夜鲸声', host: '阿浪', frequency: '98.6 MHz', likes })
    if (path === '/api/like' && request.method === 'POST') {
      request.resume()
      likes += 1
      return send(200, { likes })
    }
    if (path === '/api/offline') return send(503, { message: '电台休息中，请稍后再试。' })
    if (path === '/favicon.ico') {
      response.writeHead(204).end()
      return
    }
    send(404, { message: '没有这个节目。' })
  })
  return demo
}

export { openDemo }
