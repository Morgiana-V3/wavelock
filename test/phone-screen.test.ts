/** 手机整机画面：视频切帧、尺寸识别、失败回退，以及触摸命令的合并与常驻通道。 */
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPhoneScreen, fitVideo, parseScreenSize } from '@/main/module/mobile/screen'
import { createInputQueue, createPhoneShell } from '@/main/module/mobile/shell'
import { createFrameSplitter, openVideo, type VideoFrame } from '@/main/module/mobile/video'

const unit = (...bytes: number[]) => Buffer.from([0, 0, 0, 1, ...bytes])
const sps = unit(0x67, 0x64, 0x00, 0x32, 0xac)
const pps = unit(0x68, 0xee, 0x06)
const keyFrame = unit(0x65, 0xb8, 0x11, 0x22)
const delta = (value: number) => unit(0x61, 0x9a, value, 0x33)

const fakeChild = () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(() => true)
  })
  return { child, process: child as unknown as ChildProcess }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('视频切帧', () => {
  const setup = () => {
    const frames: VideoFrame[] = []
    const onBroken = vi.fn()
    return { frames, onBroken, splitter: createFrameSplitter({ onFrame: (f) => frames.push(f), onBroken }) }
  }

  it('下一帧开头一到就交出上一帧，关键帧带上解码参数', () => {
    const { frames, splitter } = setup()
    splitter.push(Buffer.concat([sps, pps, keyFrame]))
    expect(frames).toHaveLength(0)
    splitter.push(delta(1))
    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({ key: true, codec: 'avc1.640032' })
    expect(Buffer.from(frames[0]?.data ?? [])).toEqual(Buffer.concat([sps, pps, keyFrame]))
  })

  it('画面静止时短暂停顿后交出最后一帧', () => {
    const { frames, splitter } = setup()
    splitter.push(Buffer.concat([sps, pps, keyFrame, delta(1)]))
    expect(frames).toHaveLength(1)
    vi.advanceTimersByTime(12)
    expect(frames).toHaveLength(2)
    expect(Buffer.from(frames[1]?.data ?? [])).toEqual(delta(1))
    splitter.push(delta(2))
    vi.advanceTimersByTime(12)
    expect(frames).toHaveLength(3)
  })

  it('数据在任意位置断开，结果都一样', () => {
    const all = Buffer.concat([sps, pps, keyFrame, delta(1), delta(2), keyFrame, delta(3)])
    for (let size = 1; size <= 9; size++) {
      const { frames, onBroken, splitter } = setup()
      for (let at = 0; at < all.length; at += size) splitter.push(all.subarray(at, at + size))
      vi.advanceTimersByTime(12)
      expect(frames.map((f) => f.key)).toEqual([true, false, false, true, false])
      expect(onBroken).not.toHaveBeenCalled()
    }
  })

  it('同一帧的多个分片合在一起，首个关键帧之前的内容丢弃', () => {
    const { frames, splitter } = setup()
    const part = unit(0x61, 0x12, 0x44)
    splitter.push(Buffer.concat([delta(9), sps, pps, keyFrame, delta(1), part, delta(2)]))
    vi.advanceTimersByTime(12)
    expect(frames).toHaveLength(3)
    expect(Buffer.from(frames[1]?.data ?? [])).toEqual(Buffer.concat([delta(1), part]))
  })

  it('已交出的帧又来了剩余数据时要求重新开始', () => {
    const { onBroken, splitter } = setup()
    splitter.push(Buffer.concat([sps, pps, keyFrame]))
    vi.advanceTimersByTime(12)
    splitter.push(Buffer.from([0x55, 0x66, 0x77, 0x88]))
    expect(onBroken).toHaveBeenCalledOnce()
  })
})

describe('手机录屏进程', () => {
  const start = () => {
    const { child, process } = fakeChild()
    const [onFrame, onEnd, kill] = [vi.fn(), vi.fn(), vi.fn()]
    const video = openVideo({
      adb: 'adb',
      serial: 'S',
      width: 736,
      height: 1600,
      onFrame,
      onEnd,
      kill,
      launch: () => process
    })
    return { child, onFrame, onEnd, kill, video }
  }

  it('先读进程号，关闭时结束手机端录屏且不再回调', () => {
    const { child, onFrame, onEnd, kill, video } = start()
    child.stdout.emit('data', Buffer.from('194'))
    child.stdout.emit('data', Buffer.concat([Buffer.from('06\n'), sps, pps, keyFrame, delta(1)]))
    expect(onFrame).toHaveBeenCalledOnce()
    video.close()
    child.emit('close')
    vi.advanceTimersByTime(50)
    expect(kill).toHaveBeenCalledExactlyOnceWith(19406)
    expect(child.kill).toHaveBeenCalledOnce()
    expect(onFrame).toHaveBeenCalledOnce()
    expect(onEnd).not.toHaveBeenCalled()
  })

  it('录屏自己退出时通知一次', () => {
    const { child, onEnd } = start()
    child.stdout.emit('data', Buffer.from('7\nUnable to open\n'))
    child.emit('close')
    child.emit('error', new Error('x'))
    expect(onEnd).toHaveBeenCalledOnce()
  })
})

describe('整机画面', () => {
  const dump = (cur: string) =>
    `  Display: mDisplayId=1 (organized)\n    init=976x596 cur=976x596\n mImeWindow=null  Display: mDisplayId=0 (organized)\n    init=1200x2608 cur=${cur} app=${cur}`

  it('双屏手机取主屏当前方向，并按长边缩成偶数尺寸', () => {
    expect(parseScreenSize(dump('2608x1200'))).toEqual({ width: 2608, height: 1200 })
    expect(parseScreenSize('cur=1x2')).toBeUndefined()
    expect(fitVideo({ width: 1200, height: 2608 }, 1600, 2)).toEqual({ width: 736, height: 1600 })
    expect(fitVideo({ width: 1080, height: 2400 }, 1280, 16)).toEqual({ width: 576, height: 1280 })
    expect(fitVideo({ width: 480, height: 800 }, 1600, 2)).toEqual({ width: 480, height: 800 })
  })

  const setup = (run: (command: string) => Promise<string>) => {
    const opened: Parameters<typeof openVideo>[0][] = []
    const closed: number[] = []
    const events = {
      capture: vi.fn(async () => Buffer.from('png')),
      onSize: vi.fn(),
      onVideo: vi.fn(),
      onImage: vi.fn(),
      onError: vi.fn()
    }
    const screen = createPhoneScreen({
      adb: 'adb',
      serial: 'S',
      shell: { run, close: async () => undefined },
      ...events,
      open: (options) => {
        const index = opened.push(options) - 1
        return { close: () => void closed.push(index) }
      }
    })
    return { screen, opened, closed, ...events }
  }

  it('横屏后按新方向重开，新视频流的第一帧有标记', async () => {
    let cur = '1200x2608'
    const { screen, opened, closed, onSize, onVideo } = setup(async () => dump(cur))
    await screen.start()
    expect(opened[0]).toMatchObject({ width: 1200, height: 2608 })
    const frame = { key: true, codec: 'avc1.640032', data: new Uint8Array(1) }
    opened[0]?.onFrame(frame)
    opened[0]?.onFrame(frame)
    expect(onVideo.mock.calls.map(([item]) => item.start)).toEqual([true, false])
    cur = '2608x1200'
    await vi.advanceTimersByTimeAsync(1000)
    expect(onSize).toHaveBeenLastCalledWith({ width: 2608, height: 1200 })
    expect(closed).toEqual([0])
    expect(opened[1]).toMatchObject({ width: 2608, height: 1200 })
    screen.close()
    expect(closed).toEqual([0, 1])
  })

  it('短时间内反复解码出错时降低分辨率，偶尔一次不降', async () => {
    const { screen, opened } = setup(async () => dump('1200x2608'))
    await screen.start()
    await vi.advanceTimersByTimeAsync(20_000)
    screen.restart()
    expect(opened.at(-1)).toMatchObject({ width: 1200, height: 2608 })
    screen.restart()
    expect(opened.at(-1)).toMatchObject({ width: 736, height: 1600 })
    screen.close()
  })

  it('手机不支持视频时换尺寸再试，仍失败则改用截图', async () => {
    const { screen, opened, onImage } = setup(async () => dump('1200x2608'))
    await screen.start()
    opened[0]?.onEnd()
    await vi.advanceTimersByTimeAsync(0)
    expect(opened).toHaveLength(2)
    expect(opened[1]).toMatchObject({ width: 736, height: 1600 })
    opened[1]?.onEnd()
    await vi.advanceTimersByTimeAsync(0)
    opened[2]?.onEnd()
    await vi.advanceTimersByTimeAsync(250)
    expect(opened).toHaveLength(3)
    expect(onImage.mock.calls.length).toBeGreaterThan(1)
    screen.close()
    const count = onImage.mock.calls.length
    await vi.advanceTimersByTimeAsync(1000)
    expect(onImage).toHaveBeenCalledTimes(count)
  })

  const frame = { key: true, codec: 'avc1.640032', data: new Uint8Array(1) }

  it('隔很久才中断一次时始终保持视频，不会累计成截图', async () => {
    const { screen, opened, onImage } = setup(async () => dump('1200x2608'))
    await screen.start()
    for (let i = 0; i < 12; i++) {
      opened.at(-1)?.onFrame(frame)
      await vi.advanceTimersByTimeAsync(11_000)
      opened.at(-1)?.onEnd()
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(opened).toHaveLength(13)
    expect(opened.at(-1)).toMatchObject({ width: 1200, height: 2608 })
    expect(onImage).not.toHaveBeenCalled()
    screen.close()
  })

  it('退回截图后定期重试视频，恢复后晚到的截图不会顶掉视频', async () => {
    const { screen, opened, capture, onImage, onVideo } = setup(async () => dump('1200x2608'))
    await screen.start()
    for (let i = 0; i < 3; i++) {
      opened.at(-1)?.onEnd()
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(onImage).toHaveBeenCalled()
    let finish: (png: Buffer<ArrayBuffer>) => void = () => undefined
    capture.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(opened).toHaveLength(4)
    expect(opened[3]).toMatchObject({ width: 1200, height: 2608 })
    opened[3]?.onFrame(frame)
    const count = onImage.mock.calls.length
    finish(Buffer.from('late'))
    await vi.advanceTimersByTimeAsync(2000)
    expect(onImage).toHaveBeenCalledTimes(count)
    expect(onVideo).toHaveBeenLastCalledWith({ ...frame, start: true })
    screen.close()
  })

  it('短时间内反复中断先降低分辨率', async () => {
    const { screen, opened } = setup(async () => dump('1200x2608'))
    await screen.start()
    for (let i = 0; i < 6; i++) {
      opened.at(-1)?.onFrame(frame)
      opened.at(-1)?.onEnd()
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(opened.at(-1)).toMatchObject({ width: 736, height: 1600 })
    screen.close()
  })

  it('拔线后提示一次并停止', async () => {
    let isGone = false
    const { screen, closed, onError } = setup(async () => {
      if (isGone) throw new Error('gone')
      return dump('1200x2608')
    })
    await screen.start()
    isGone = true
    await vi.advanceTimersByTimeAsync(5000)
    expect(onError).toHaveBeenCalledOnce()
    expect(closed).toEqual([0])
  })
})

describe('触摸发送', () => {
  it('手机忙时只保留最新位置，按下和抬起一个不丢', async () => {
    const push = createInputQueue()
    const sent: string[] = []
    const step = (name: string, merge = false) =>
      push({
        merge,
        run: async () => {
          sent.push(name)
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
      })
    const done = [
      step('down'),
      step('m1', true),
      step('m2', true),
      step('m3', true),
      step('up'),
      step('home')
    ]
    await vi.advanceTimersByTimeAsync(100)
    await Promise.all(done)
    expect(sent).toEqual(['down', 'm3', 'up', 'home'])
  })

  it('命令共用一个通道逐条返回，断开后下一条重新建立', async () => {
    const children: ReturnType<typeof fakeChild>[] = []
    const shell = createPhoneShell({
      adb: 'adb',
      serial: 'S',
      launch: () => {
        const item = fakeChild()
        children.push(item)
        item.child.stdin.on('data', (data: Buffer) => {
          const [, command, mark] = /^(.*?) 2>&1; echo (\S+)/.exec(data.toString()) ?? []
          if (command === 'hang') return
          item.child.stdout.write(command + ' ok\n')
          item.child.stdout.write(mark + '\n')
        })
        return item.process
      }
    })
    expect(await Promise.all([shell.run('a'), shell.run('b')])).toEqual(['a ok', 'b ok'])
    expect(children).toHaveLength(1)
    const hung = expect(shell.run('hang')).rejects.toThrow('手机连接已中断')
    await vi.advanceTimersByTimeAsync(4000)
    await hung
    expect(children[0]?.child.kill).toHaveBeenCalledOnce()
    expect(await shell.run('c')).toBe('c ok')
    expect(children).toHaveLength(2)
    await shell.close()
    expect(children[1]?.child.stdin.writableEnded).toBe(true)
  })
})
