/** 把电脑上的开发端口映射到 USB 手机，让手机用 localhost 打开本机项目。只清理自己建立的映射。 */
import { connect, createServer, type Server } from 'node:net'
import { problem } from '@/main/lib/result'

type Options = {
  runAdb: (args: string[]) => Promise<string>
  /** 端口正由界面上的 USB 代理使用时保留映射 */
  isUsed: (serial: string, port: number) => boolean
}
type Shared = { serial: string; port: number; relay?: Server }

const isListening = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host, port })
    const finish = (result: boolean) => {
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(800, () => finish(false))
    socket.once('connect', () => finish(true)).once('error', () => finish(false))
  })

/** adb 只连接电脑的 IPv4 回环地址，Vite 等服务可能只监听 ::1，需要在两者之间中转。 */
const openRelay = async (port: number) => {
  const server = createServer((client) => {
    const target = connect({ host: '::1', port })
    client.on('error', () => target.destroy()).on('close', () => target.destroy())
    // 正常结束由 pipe 关闭，等剩余数据写完；只有出错时才直接断开。
    target.on('error', () => client.destroy())
    client.pipe(target).pipe(client)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  server.unref()
  return server
}
const portOf = (server: Server) => (server.address() as { port: number }).port

/** 每行形如 `UsbFfs tcp:5173 tcp:5173`，依次为连接、手机端口和电脑端口。 */
const parseReverse = (text: string) =>
  new Map(
    [...text.matchAll(/^\S+\s+tcp:(\d+)\s+(\S+)$/gm)].map((match) => [Number(match[1]), match[2]] as const)
  )

const createPhonePorts = ({ runAdb, isUsed }: Options) => {
  const shared = new Map<string, Shared>()

  const share = async (serial: string, port: number) => {
    if (port < 1024) throw problem('INVALID_PORT', '手机无法映射 1024 以下的端口，请让项目使用更大的端口。')
    const key = serial + ':' + port
    const isV4 = await isListening('127.0.0.1', port)
    if (!isV4 && !(await isListening('::1', port)))
      throw problem('SERVER_NOT_RUNNING', '电脑的 ' + port + ' 端口没有服务，请先启动项目。')
    const current = parseReverse(await runAdb(['-s', serial, 'reverse', '--list'])).get(port)
    const own = shared.get(key)
    if (own) {
      const isSame = current === 'tcp:' + (own.relay ? portOf(own.relay) : port)
      if (isSame && Boolean(own.relay) === !isV4) return
      own.relay?.close()
      shared.delete(key)
    } else if (current) {
      if (current === 'tcp:' + port && isV4) return
      throw problem('PORT_IN_USE', '手机的 ' + port + ' 端口已映射到其他服务，请先断开原来的映射。')
    }
    const relay = isV4 ? undefined : await openRelay(port)
    try {
      await runAdb(['-s', serial, 'reverse', 'tcp:' + port, 'tcp:' + (relay ? portOf(relay) : port)])
    } catch {
      relay?.close()
      throw problem('PORT_FAILED', '无法映射手机的 ' + port + ' 端口，它可能已被手机上的应用占用。')
    }
    shared.set(key, { serial, port, relay })
  }

  /** 省略 serial 时清理全部手机。 */
  const release = async (serial?: string) => {
    const items = [...shared].filter(([, item]) => !serial || item.serial === serial)
    for (const [key] of items) shared.delete(key)
    await Promise.all(
      items.map(async ([, item]) => {
        if (!isUsed(item.serial, item.port))
          await runAdb(['-s', item.serial, 'reverse', '--remove', 'tcp:' + item.port]).catch(() => undefined)
        item.relay?.close()
      })
    )
  }

  return {
    share,
    release,
    get size() {
      return shared.size
    }
  }
}

export type PhonePorts = ReturnType<typeof createPhonePorts>
export { createPhonePorts, parseReverse }
