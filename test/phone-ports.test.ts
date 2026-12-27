/** 手机端口映射：IPv6 中转、已有映射保护与清理范围。adb 用内存替身，本机连接真实建立。 */
import { once } from 'node:events'
import { connect, createServer, type AddressInfo } from 'node:net'
import { expect, it, onTestFinished } from 'vitest'
import { createPhonePorts, parseReverse } from '@/main/module/mobile'

const serve = async (host: string, content: string | Buffer = 'hello') => {
  const server = createServer((socket) => {
    // 端口探测会立即断开
    socket.on('error', () => undefined).end(content)
  }).listen(0, host)
  await once(server, 'listening')
  onTestFinished(() => void server.close())
  return (server.address() as AddressInfo).port
}
const setup = (used: number[] = []) => {
  const table = new Map<number, string>()
  const ports = createPhonePorts({
    isUsed: (_serial, port) => used.includes(port),
    runAdb: async (args) => {
      const [, , , first, second] = args
      if (first === '--list') return [...table].map(([port, to]) => `UsbFfs tcp:${port} ${to}`).join('\n')
      if (first === '--remove') table.delete(Number(second.slice(4)))
      else table.set(Number(first.slice(4)), second)
      return ''
    }
  })
  onTestFinished(() => ports.release())
  return { ports, table }
}

it('IPv4 服务直接映射，重复调用不重建，只清理自己建立的映射', async () => {
  const port = await serve('127.0.0.1')
  const { ports, table } = setup()
  table.set(9999, 'tcp:9999')
  await ports.share('P1', port)
  await ports.share('P1', port)
  expect(table.get(port)).toBe('tcp:' + port)
  await ports.release('P2')
  expect(table.has(port)).toBe(true)
  await ports.release('P1')
  expect([...table.keys()]).toEqual([9999])
})

it('只监听 IPv6 的服务经 IPv4 中转访问', async () => {
  const content = Buffer.alloc(8 * 1024 * 1024, 7)
  const port = await serve('::1', content)
  const { ports, table } = setup()
  await ports.share('P1', port)
  const relay = Number(table.get(port)?.slice(4))
  expect(relay).not.toBe(port)
  const socket = connect(relay, '127.0.0.1')
  let size = 0
  for await (const chunk of socket) size += chunk.length
  expect(size).toBe(content.length)
})

it('不覆盖已有映射，不移除 USB 代理仍在使用的端口，端口无服务时提示', async () => {
  const port = await serve('127.0.0.1')
  const taken = setup()
  taken.table.set(port, 'tcp:1234')
  await expect(taken.ports.share('P1', port)).rejects.toMatchObject({ code: 'PORT_IN_USE' })
  const used = setup([port])
  await used.ports.share('P1', port)
  await used.ports.release()
  expect(used.table.has(port)).toBe(true)
  await expect(used.ports.share('P1', 80)).rejects.toMatchObject({ code: 'INVALID_PORT' })
  const idle = createServer().listen(0, '127.0.0.1')
  await once(idle, 'listening')
  const closed = (idle.address() as AddressInfo).port
  idle.close()
  await once(idle, 'close')
  await expect(used.ports.share('P1', closed)).rejects.toMatchObject({ code: 'SERVER_NOT_RUNNING' })
})

it('解析 adb reverse 列表', () => {
  expect([...parseReverse('UsbFfs tcp:5173 tcp:62001\nUsbFfs localabstract:x tcp:1\n')]).toEqual([
    [5173, 'tcp:62001']
  ])
})
