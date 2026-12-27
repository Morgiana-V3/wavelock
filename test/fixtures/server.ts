/** 测试用的临时 HTTP 服务，销毁时连同长连接一起释放。 */
import { createServer, type RequestListener } from 'node:http'
import { limit } from '@/config/limit'
import { getErrorCode } from '@/main/lib/result'

/** 在明确指定的单个地址分配随机端口。 */
const listen = async (host: string, handler: RequestListener) => {
  const server = createServer({ requestTimeout: limit.timeoutMs, headersTimeout: limit.timeoutMs }, handler)
  server.maxConnections = 32
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  server.on('error', (error) => console.error('本地服务异常', getErrorCode(error)))
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('无法获取本地服务地址')
  }
  const origin = `http://${host}:${address.port}`

  const close = () => {
    server.close()
    server.closeAllConnections()
  }

  return { origin, close }
}

export const server = { listen }
