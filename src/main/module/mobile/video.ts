/** 手机自带录屏工具输出的 H.264 实时视频：启动、按帧切分和结束。 */
import { spawn, type ChildProcess } from 'node:child_process'

type VideoFrame = {
  key: boolean
  /** 仅关键帧携带，供解码器初始化 */
  codec?: string
  data: Uint8Array
}

const mark = Buffer.from([0, 0, 1])
const prefix = Buffer.from([0, 0, 0, 1])

const isStart = (data: Buffer) =>
  data[0] === 0 && (data.length < 4 || (data[1] === 0 && (data[2] === 1 || (data[2] === 0 && data[3] === 1))))

/**
 * 把连续的 Annex-B 数据切成一帧一帧。
 * 画面静止后不会再有下一帧来标明结尾，因此停顿 idleMs 后直接视为到齐。
 */
const createFrameSplitter = (options: {
  onFrame: (frame: VideoFrame) => void
  /** 已经交出的一帧后面又来了剩余数据，需要重新开始 */
  onBroken: () => void
  idleMs?: number
}) => {
  let buffer: Buffer = Buffer.alloc(0)
  let timer: ReturnType<typeof setTimeout> | undefined
  let settled = false
  let codec = ''
  let config: Buffer[] = []
  let slices: Buffer[] = []
  let key = false
  let ready = false

  const finish = () => {
    if (!slices.length) return
    const parts = key ? [...config, ...slices] : slices
    slices = []
    if (key && codec) ready = true
    if (!ready) return
    const data = Buffer.concat(parts.flatMap((part) => [prefix, part]))
    options.onFrame({ key, ...(key && { codec }), data: new Uint8Array(data) })
  }

  /** 新的一帧从非续片的数据开始，第二字节最高位为 1 表示这是该帧的首个分片。 */
  const isNext = (head: number, next: number) => {
    const type = head & 31
    return (type !== 1 && type !== 5) || (next & 0x80) !== 0
  }

  const take = (raw: Buffer) => {
    let end = raw.length
    while (end && raw[end - 1] === 0) end--
    if (end < 2) return
    const unit = raw.subarray(0, end)
    const type = (unit[0] ?? 0) & 31
    if (isNext(unit[0] ?? 0, unit[1] ?? 0)) finish()
    if (type === 7) {
      codec = 'avc1.' + unit.subarray(1, 4).toString('hex')
      config = [unit]
    } else if (type === 8) config.push(unit)
    else if (type === 1 || type === 5) {
      key = type === 5
      slices.push(unit)
    }
  }

  const flush = () => {
    const start = buffer.indexOf(mark)
    if (start < 0) return
    take(buffer.subarray(start + 3))
    finish()
    buffer = Buffer.alloc(0)
    settled = true
  }

  const push = (chunk: Buffer) => {
    if (!chunk.length) return
    clearTimeout(timer)
    if (settled && !isStart(chunk)) return options.onBroken()
    settled = false
    // 起始码可能跨越两段数据，向前多看两个字节。
    let from = Math.max(0, buffer.length - 2)
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
    let start = buffer.indexOf(mark)
    from = Math.max(from, start + 3)
    while (start >= 0) {
      const next = buffer.indexOf(mark, from)
      if (next < 0) break
      take(buffer.subarray(start + 3, next))
      start = next
      from = next + 3
    }
    if (start > 0) buffer = buffer.subarray(start)
    // 下一帧的开头已到，说明上一帧完整，不必等下一帧收完。
    if (start >= 0 && buffer.length > 4 && isNext(buffer[3] ?? 0, buffer[4] ?? 0)) finish()
    timer = setTimeout(flush, options.idleMs ?? 12)
  }

  return { push, close: () => clearTimeout(timer) }
}

type Launch = (command: string, args: string[]) => ChildProcess

const launch: Launch = (command, args) =>
  spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })

/** 启动一次录屏。手机端进程号写在视频前的第一行，画面静止时必须靠它主动结束录屏。 */
const openVideo = (options: {
  adb: string
  serial: string
  width: number
  height: number
  onFrame: (frame: VideoFrame) => void
  onEnd: () => void
  /** 结束手机上的录屏进程 */
  kill: (pid: number) => void
  launch?: Launch
}) => {
  const child = (options.launch ?? launch)(options.adb, [
    '-s',
    options.serial,
    'exec-out',
    'echo $$; exec screenrecord --output-format=h264 --time-limit 0 --bit-rate 12M --size ' +
      options.width +
      'x' +
      options.height +
      ' -'
  ])
  let isClosed = false
  let pid = 0
  let head: Buffer | undefined = Buffer.alloc(0)

  const close = () => {
    if (isClosed) return
    isClosed = true
    splitter.close()
    child.kill()
    if (pid) options.kill(pid)
  }
  const end = () => {
    if (isClosed) return
    close()
    options.onEnd()
  }
  const splitter = createFrameSplitter({
    onFrame: (frame) => {
      if (!isClosed) options.onFrame(frame)
    },
    onBroken: end
  })

  child.stdout?.on('data', (data: Buffer) => {
    if (isClosed) return
    if (!head) return splitter.push(data)
    head = Buffer.concat([head, data])
    const line = head.indexOf(10)
    if (line < 0) return
    pid = Number.parseInt(head.subarray(0, line).toString('latin1'), 10) || 0
    const rest = head.subarray(line + 1)
    head = undefined
    splitter.push(rest)
  })
  child.once('error', end)
  child.once('close', end)
  return { close }
}

export type { VideoFrame }
export { createFrameSplitter, openVideo }
