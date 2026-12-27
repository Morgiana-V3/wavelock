/** 记住手机后随本机代理自动接入，插拔、停止和主动断开时的行为。 */
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { problem } from '@/main/lib/result'
import { createTrackReader, createUsbAuto } from '@/main/module/mobile/auto'

const frame = (...lines: string[]) => {
  const text = lines.map((line) => line + '\n').join('')
  return Buffer.from(Buffer.byteLength(text).toString(16).padStart(4, '0') + text)
}
const phone = (serial: string) => ({ serial, syncPcProxy: true, extraPorts: [5173] })
const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

const setup = async (fail: () => boolean = () => false) => {
  const directory = await mkdtemp(join(tmpdir(), 'wavelock-usb-auto-'))
  const path = join(directory, 'phones.json')
  const children: (ChildProcess & { stdout: PassThrough })[] = []
  let active: { serial: string; model: string } | null = null
  const connects: string[] = []
  const notices: string[] = []
  const usb = {
    get active() {
      return active
    },
    findAdb: async () => 'adb',
    connect: vi.fn(async (input: { serial: string; isWanted: () => boolean }) => {
      await settle(2)
      if (!input.isWanted()) return
      connects.push(input.serial)
      if (fail()) throw problem('ADB_FAILED', '接入失败')
      active = { serial: input.serial, model: '手机 ' + input.serial }
    }),
    markLost: () => {
      active = null
    }
  }
  const open = () =>
    createUsbAuto({
      path,
      usb,
      getProxyPort: () => 8899,
      onNotice: (text) => notices.push(text),
      retryMs: [5, 5],
      watch: () => {
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: vi.fn() })
        children.push(child as never)
        return child as never
      }
    })
  const auto = await open()
  onTestFinished(async () => {
    auto.stop()
    await rm(directory, { recursive: true, force: true })
  })
  return {
    auto,
    open,
    path,
    children,
    connects,
    notices,
    usb,
    plug: async (...serials: string[]) => {
      children.at(-1)!.stdout.write(frame(...serials.map((serial) => serial + '\tdevice')))
      await settle()
    },
    setActive: (value: typeof active) => (active = value)
  }
}

describe('手机自动接入', () => {
  it('分段到达的设备列表按长度拼接，只取已授权的手机', () => {
    const lists: string[][] = []
    const read = createTrackReader((list) => lists.push(list))
    const data = Buffer.concat([
      Buffer.from('* daemon started successfully\n'),
      frame('A1\tdevice', 'B2\tunauthorized'),
      Buffer.from('0000')
    ])
    for (const byte of data) read(Buffer.from([byte]))
    expect(lists).toEqual([['A1'], []])
  })

  it('没有接入过手机时不监听，记住后插上就接入，拔出重插再次接入', async () => {
    const { auto, children, plug, connects, notices, usb, path } = await setup()
    auto.start()
    await settle()
    expect(children).toHaveLength(0)
    await auto.remember(phone('A1'))
    await settle()
    expect(children).toHaveLength(1)
    await plug('B2')
    expect(connects).toEqual([])
    await plug('A1', 'B2')
    expect(usb.active?.serial).toBe('A1')
    expect(usb.connect.mock.calls[0][0]).toMatchObject({ ...phone('A1'), proxyPort: 8899 })
    expect(notices).toEqual([expect.stringContaining('已自动接入 手机 A1')])
    await plug('B2')
    expect(usb.active).toBeNull()
    await plug('A1')
    expect(connects).toEqual(['A1', 'A1'])
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual([phone('A1')])
  })

  it('停止代理后不再接入但仍记得手机，重新打开应用也一样', async () => {
    const { auto, open, children, plug, connects, setActive } = await setup()
    auto.start()
    await auto.remember(phone('A1'))
    await settle()
    const [first] = children
    auto.stop()
    expect(first.kill).toHaveBeenCalled()
    first.stdout.write(frame('A1\tdevice'))
    await settle()
    expect(connects).toEqual([])
    setActive(null)
    const next = await open()
    onTestFinished(() => next.stop())
    next.start()
    await settle()
    await plug('A1')
    expect(connects).toEqual(['A1'])
  })

  it('主动断开后忘记手机并停止监听', async () => {
    const { auto, children, plug, connects, setActive, path } = await setup()
    auto.start()
    await auto.remember(phone('A1'))
    await settle()
    await plug('A1')
    await auto.forget('A1')
    setActive(null)
    expect(children[0].kill).toHaveBeenCalled()
    await plug('A1')
    expect(connects).toEqual(['A1'])
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual([])
  })

  it('连续失败后停止重试并只提示一次，重新插拔后再试', async () => {
    let isBroken = true
    const { auto, plug, connects, notices, usb } = await setup(() => isBroken)
    auto.start()
    await auto.remember(phone('A1'))
    await settle()
    await plug('A1')
    await settle(120)
    expect(connects).toHaveLength(3)
    expect(notices).toEqual(['手机未能自动接入。接入失败'])
    isBroken = false
    await plug()
    await plug('A1')
    expect(usb.active?.serial).toBe('A1')
  })
})
