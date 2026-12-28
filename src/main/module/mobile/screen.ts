/** 手机整机画面：优先用实时视频，手机不支持时退回逐张截图；横竖屏切换后自动重开。 */
import { problem } from '@/main/lib/result'
import type { PhoneShell } from './shell'
import { openVideo, type VideoFrame } from './video'

type Size = { width: number; height: number }

/** 部分手机有多块屏幕，只取主屏当前方向的尺寸。 */
const parseScreenSize = (text: string): Size | undefined => {
  const main = text.split(/(?=mDisplayId=)/).find((part) => /^mDisplayId=0\b/.test(part))
  const match = /\bcur=(\d+)x(\d+)/.exec(main ?? '')
  return match ? { width: Number(match[1]), height: Number(match[2]) } : undefined
}

/** 长边超过 longest 时按比例缩小。编码器只接受偶数尺寸，部分手机还要求是 16 的倍数。 */
const fitVideo = (size: Size, longest: number, step: number): Size => {
  const scale = Math.min(1, longest / Math.max(size.width, size.height))
  const round = (value: number) => Math.max(step, Math.round((value * scale) / step) * step)
  return { width: round(size.width), height: round(size.height) }
}

/** 先用手机原始分辨率，文字才清楚。编码器不支持或电脑解码跟不上时再逐级缩小。 */
const tries = [
  { longest: Infinity, step: 2 },
  { longest: 1600, step: 2 },
  { longest: 1280, step: 16 }
]

/** 视频持续这么久后再中断，视为偶发，不计入连续中断 */
const steadyMs = 10_000

/** 退回截图后，隔这么久再试一次视频。仍不行就把间隔加倍，最长五分钟 */
const retryMs = 30_000
const maxRetryMs = 300_000

const createPhoneScreen = (options: {
  adb: string
  serial: string
  shell: PhoneShell
  capture: () => Promise<Buffer>
  onSize: (size: Size) => void
  onVideo: (frame: VideoFrame & { start: boolean }) => void
  onImage: (png: Buffer) => void
  onError: (message: string) => void
  open?: typeof openVideo
  pollMs?: number
  retryMs?: number
}) => {
  let isClosed = false
  let size: Size = { width: 0, height: 0 }
  let video: ReturnType<typeof openVideo> | undefined
  let attempt = 0
  let restarts = 0
  let playToken = 0
  let misses = 0
  let isStill = false
  let retryWait = options.retryMs ?? retryMs
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let nextTimer: ReturnType<typeof setTimeout> | undefined
  let firstTimer: ReturnType<typeof setTimeout> | undefined

  const close = () => {
    isClosed = true
    clearTimeout(pollTimer)
    clearTimeout(nextTimer)
    clearTimeout(firstTimer)
    clearTimeout(retryTimer)
    video?.close()
    video = undefined
  }

  const fail = (message: string) => {
    if (isClosed) return
    close()
    options.onError(message)
  }

  const readSize = async () => {
    const found = parseScreenSize(
      await options.shell.run("dumpsys window displays | grep -E 'mDisplayId=|cur='")
    )
    if (found) return found
    const match = /(\d+)x(\d+)(?!.*\d+x\d+)/s.exec(await options.shell.run('wm size'))
    if (!match) throw problem('SCREEN_FAILED', '无法读取手机屏幕尺寸。')
    return { width: Number(match[1]), height: Number(match[2]) }
  }

  /** canShow 在截图完成后再判断，已经改放视频时丢弃这张截图。 */
  const showStill = async (canShow: () => boolean) => {
    if (isClosed) return
    try {
      const png = await options.capture()
      if (!isClosed && canShow()) options.onImage(png)
    } catch (error) {
      if (isStill && canShow())
        return fail('读取手机画面失败：' + (error instanceof Error ? error.message : 'USB 连接中断'))
    }
    if (isStill && !isClosed && canShow()) nextTimer = setTimeout(() => void showStill(canShow), 100)
  }

  const play = () => {
    if (isClosed || isStill) return
    clearTimeout(nextTimer)
    clearTimeout(firstTimer)
    video?.close()
    const plan = tries[attempt]
    if (!plan) {
      isStill = true
      const token = playToken
      void showStill(() => token === playToken)
      retryTimer = setTimeout(retryVideo, retryWait)
      retryWait = Math.min(retryWait * 2, maxRetryMs)
      return
    }
    let hasFrame = false
    let openedAt = 0
    const token = ++playToken
    // 手机熄屏等情况下视频迟迟没有首帧，先用一张截图占位。
    firstTimer = setTimeout(() => {
      if (!hasFrame) void showStill(() => !hasFrame && token === playToken)
    }, 1500)
    video = (options.open ?? openVideo)({
      adb: options.adb,
      serial: options.serial,
      ...fitVideo(size, plan.longest, plan.step),
      kill: (pid) => void options.shell.run('kill ' + pid).catch(() => undefined),
      onFrame: (frame) => {
        if (!hasFrame) {
          clearTimeout(firstTimer)
          openedAt = Date.now()
        }
        options.onVideo({ ...frame, start: !hasFrame })
        hasFrame = true
      },
      onEnd: () => {
        if (isClosed) return
        clearTimeout(firstTimer)
        if (hasFrame && Date.now() - openedAt >= steadyMs) {
          restarts = 0
          retryWait = options.retryMs ?? retryMs
        } else if (!hasFrame || ++restarts > 5) {
          // 没有画面或短时间内反复中断，说明当前分辨率不稳定，换小一级，都不行才改用截图。
          attempt++
          restarts = 0
        }
        nextTimer = setTimeout(play, hasFrame ? 100 : 0)
      }
    })
  }

  /** 截图远比视频慢，不能一直停在截图上。 */
  const retryVideo = () => {
    playToken++
    isStill = false
    attempt = 0
    restarts = 0
    play()
  }

  const watch = () => {
    pollTimer = setTimeout(() => void poll(), options.pollMs ?? 1000)
  }

  const poll = async () => {
    try {
      const next = await readSize()
      if (isClosed) return
      misses = 0
      if (next.width !== size.width || next.height !== size.height) {
        size = next
        options.onSize(size)
        play()
      }
    } catch {
      if (++misses > 1) return fail('手机画面已断开，请检查 USB 数据线。')
    }
    if (!isClosed) watch()
  }

  const start = async () => {
    size = await readSize()
    if (isClosed) return
    options.onSize(size)
    play()
    watch()
  }

  /** 解码端跟不上或出错时，从新的关键帧重新开始。短时间内反复出错就降低分辨率。 */
  let restartedAt = 0
  const restart = () => {
    const now = Date.now()
    if (now - restartedAt < 10_000 && attempt < tries.length - 1) attempt++
    restartedAt = now
    play()
  }

  return { start, restart, close }
}

export type PhoneScreen = ReturnType<typeof createPhoneScreen>
export { createPhoneScreen, fitVideo, parseScreenSize }
