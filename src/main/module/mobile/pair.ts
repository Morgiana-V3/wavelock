/** 二维码凭据留在链接片段中，首台设备成功配对后立即作废。 */
import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import QRCode from 'qrcode'
import type { Mobile } from '@/module/workbench'

const pairPath = '/__wavelock__/pair'
const createKey = () => randomBytes(24).toString('base64url')

/** 限定一个浏览器和来源 IP，配对信息只保留在本次监听期间。 */
const createPair = (onChange: () => void) => {
  const token = createKey()
  const cookie = `wl_${createKey()}=${createKey()}`
  let device: string | undefined
  let qr = ''

  const isPaired = (request: IncomingMessage) =>
    Boolean(
      device &&
      device === request.socket.remoteAddress &&
      request.headers.cookie?.split(/;\s*/).includes(cookie)
    )

  /** 配对完成后跳回目标路径，不让二维码的密钥出现在代理请求中。 */
  const handle = (request: IncomingMessage, response: ServerResponse, destination: string) => {
    if (request.url !== pairPath) return false
    response.setHeader('cache-control', 'no-store')
    response.setHeader('referrer-policy', 'no-referrer')
    if (request.method === 'GET' && !device) {
      response.setHeader(
        'content-security-policy',
        "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'"
      )
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>WAVELOCK</title><body>正在连接 WAVELOCK…<script>
      const token = location.hash.slice(1)
      history.replaceState(null,'',location.pathname)
      fetch(location.pathname,{method:'POST',headers:{'x-wavelock-pair':token}})
        .then(async response=>{
          if(!response.ok) throw new Error()
          const reply=await response.json()
          location.replace(location.origin+reply.path)
        })
        .catch(()=>{document.body.textContent='配对失败，请在电脑上停止 Wi-Fi 代理后重新扫码。'})
      </script></body></html>`)
      return true
    }
    if (request.method === 'POST' && !device && request.headers['x-wavelock-pair'] === token) {
      device = request.socket.remoteAddress
      qr = ''
      response
        .writeHead(200, {
          'set-cookie': cookie + '; Path=/; HttpOnly; SameSite=Strict',
          'content-type': 'application/json'
        })
        .end(JSON.stringify({ path: destination }))
      onChange()
      return true
    }
    response.writeHead(403).end()
    return true
  }

  const generate = async (origin: string) => {
    qr = await QRCode.toDataURL(`${origin}${pairPath}#${token}`, {
      margin: 3,
      width: 320,
      color: { dark: '#1d1d1f' }
    })
  }
  const snapshot = (origin: string): Mobile => ({ origin, qr, isPaired: Boolean(device) })
  return {
    handle,
    isPaired,
    generate,
    snapshot,
    matches: (address?: string) => !!device && device === address
  }
}

export { createPair }
