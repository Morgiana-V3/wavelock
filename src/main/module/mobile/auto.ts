/** 记住接入过 USB 代理的手机。本机代理运行期间插上手机就自动接入，不需要每次手动开启。 */
import { spawn, type ChildProcess } from 'node:child_process'
import { z } from 'zod'
import { file } from '@/main/lib/file'
import { getErrorCode } from '@/main/lib/result'
import { serialPattern, type UsbActive } from './usb'

const phoneSchema = z.object({
  serial: z.string().regex(serialPattern),
  syncPcProxy: z.boolean(),
  extraPorts: z.array(z.number().int().min(1024).max(65535)).max(64)
})
type Phone = z.infer<typeof phoneSchema>
const maxPhones = 20

type Options = {
  path: string
  usb: {
    readonly active: Pick<UsbActive, 'serial' | 'model'> | null
    findAdb: () => Promise<string | null>
    /** isWanted 在真正开始前再次确认，等待期间条件可能已经变化。 */
    connect: (phone: Phone & { proxyPort: number; isWanted: () => boolean }) => Promise<unknown>
    /** 手机已经拔出，只更新状态，不再向它发送命令。 */
    markLost: () => void
  }
  getProxyPort: () => number | undefined
  onNotice: (text: string) => void
  watch?: (adb: string) => ChildProcess
  retryMs?: number[]
}

/** `adb track-devices` 每次插拔输出一份完整列表，前四位是十六进制的字节数。 */
const createTrackReader = (onList: (ready: string[]) => void) => {
  let rest = Buffer.alloc(0)
  return (data: Buffer) => {
    rest = Buffer.concat([rest, data])
    while (rest.length >= 4) {
      const head = rest.toString('latin1', 0, 4)
      if (!/^[0-9a-f]{4}$/i.test(head)) {
        // adb 服务刚启动时可能先输出提示文字，跳过这一行。
        const end = rest.indexOf(10)
        if (end < 0) return
        rest = rest.subarray(end + 1)
        continue
      }
      const size = parseInt(head, 16)
      if (rest.length < 4 + size) return
      const lines = rest.toString('utf8', 4, 4 + size).split(/\r?\n/)
      rest = rest.subarray(4 + size)
      onList(
        lines
          .map((line) => line.trim().split(/\s+/))
          .filter(([serial, state]) => serial && state === 'device')
          .map(([serial]) => serial)
      )
    }
  }
}

const createUsbAuto = async (options: Options) => {
  const { usb } = options
  // 手机刚开机时系统设置还没有就绪，稍后再试。
  const retryMs = options.retryMs ?? [2000, 5000, 15_000]
  const watch =
    options.watch ??
    ((adb) => spawn(adb, ['track-devices'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }))

  /** 最近接入的排在最前 */
  let phones: Phone[] = []
  try {
    phones = z
      .array(phoneSchema)
      .max(maxPhones)
      .parse((await file.readJson(options.path)) ?? [])
  } catch (error) {
    console.warn('已接入手机读取失败', getErrorCode(error))
  }

  let isOn = false
  let isOpening = false
  let isConnecting = false
  let child: ChildProcess | undefined
  let restart: ReturnType<typeof setTimeout> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let ready: string[] = []
  /** 本次插入后失败的次数，拔出后重新计算。 */
  const failures = new Map<string, number>()

  const save = () =>
    file
      .writeJson(options.path, phones)
      .catch((error) => console.warn('已接入手机保存失败', getErrorCode(error)))

  const getActive = () => usb.active

  const attempt = async () => {
    if (!isOn || isConnecting || usb.active) return
    const proxyPort = options.getProxyPort()
    const phone = phones.find(
      (item) => ready.includes(item.serial) && (failures.get(item.serial) ?? 0) <= retryMs.length
    )
    if (!phone || !proxyPort) return
    const isWanted = () =>
      isOn && !usb.active && ready.includes(phone.serial) && phones.some((i) => i.serial === phone.serial)
    isConnecting = true
    try {
      await usb.connect({ ...phone, proxyPort, isWanted })
      const current = getActive()
      if (current?.serial !== phone.serial) return
      failures.delete(phone.serial)
      options.onNotice(`已自动接入 ${current.model}，手机的请求正在经过 WAVELOCK。`)
    } catch (error) {
      if (!isWanted()) return
      const count = (failures.get(phone.serial) ?? 0) + 1
      failures.set(phone.serial, count)
      const delay = retryMs[count - 1]
      if (delay === undefined) {
        const reason = error instanceof Error && 'isPublic' in error ? error.message : '请检查 USB 连接。'
        options.onNotice('手机未能自动接入。' + reason)
      }
      clearTimeout(retry)
      // 次数用完后不再重试这台，仍给其他手机一次机会。
      retry = setTimeout(() => void attempt(), delay ?? 0)
    } finally {
      isConnecting = false
    }
  }

  const applyList = (list: string[]) => {
    ready = list
    for (const serial of failures.keys()) if (!list.includes(serial)) failures.delete(serial)
    if (usb.active && !list.includes(usb.active.serial)) usb.markLost()
    void attempt()
  }

  const open = async () => {
    if (!isOn || !phones.length || child || isOpening) return
    isOpening = true
    const adb = await usb.findAdb().finally(() => (isOpening = false))
    if (!adb || !isOn || !phones.length || child) return
    const next = watch(adb)
    child = next
    const read = createTrackReader(applyList)
    next.stdout?.on('data', (data: Buffer) => next === child && read(data))
    const lost = () => {
      if (next !== child) return
      child = undefined
      // adb 服务退出后端口映射全部失效，重新监听后再接入。
      applyList([])
      clearTimeout(restart)
      restart = setTimeout(() => void open(), 3000)
    }
    next.once('error', lost)
    next.once('close', lost)
  }

  const close = () => {
    clearTimeout(restart)
    clearTimeout(retry)
    const old = child
    child = undefined
    ready = []
    failures.clear()
    old?.kill()
  }

  return {
    /** 本机代理启动后调用。没有接入过手机时不启动任何监听。 */
    start: () => {
      isOn = true
      void open()
    },
    stop: () => {
      isOn = false
      close()
    },
    remember: async (phone: Phone) => {
      phones = [phone, ...phones.filter((item) => item.serial !== phone.serial)].slice(0, maxPhones)
      void open()
      await save()
    },
    forget: async (serial: string) => {
      if (!phones.some((item) => item.serial === serial)) return
      phones = phones.filter((item) => item.serial !== serial)
      if (!phones.length) close()
      await save()
    }
  }
}

export { createTrackReader, createUsbAuto }
