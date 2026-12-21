/** SOCKS5 无认证上游。域名由上游解析，连接建立后交回原来的 TLS 校验流程。 */
import { connect, isIP } from 'node:net'
import { once } from 'node:events'

const openSocks = async (
  via: { hostname: string; port?: number },
  host: string,
  port: number,
  signal: AbortSignal
) => {
  const socket = connect({ host: via.hostname.replace(/^\[|\]$/g, ''), port: via.port ?? 1080, signal })
  const read = async (n: number): Promise<Buffer> => {
    while (!socket.destroyed && !socket.readableEnded) {
      const bytes = socket.read(n)
      if (bytes) return bytes
      const wait = new AbortController()
      const options = { signal: AbortSignal.any([signal, wait.signal]) }
      try {
        await Promise.race([once(socket, 'readable', options), once(socket, 'close', options)])
      } finally {
        wait.abort()
      }
    }
    throw new Error('SOCKS 握手中断')
  }
  try {
    await once(socket, 'connect')
    socket.write(Buffer.from([5, 1, 0]))
    const hello = await read(2)
    if (hello[0] !== 5 || hello[1] !== 0) throw new Error('上游需要认证')
    const name = Buffer.from(host)
    if (name.length > 255) throw new Error('目标过长')
    const address = isIP(host) === 4 ? [1, ...host.split('.').map(Number)] : [3, name.length, ...name]
    socket.write(Buffer.from([5, 1, 0, ...address, port >> 8, port & 255]))
    const response = await read(4)
    if (response[0] !== 5 || response[1] !== 0) throw new Error('SOCKS 目标不可达')
    const size = response[3] === 1 ? 4 : response[3] === 4 ? 16 : response[3] === 3 ? (await read(1))[0] : 0
    if (!size) throw new Error('SOCKS 地址无效')
    await read(size + 2)
    return socket
  } catch (error) {
    socket.destroy()
    throw error
  }
}
export { openSocks }
