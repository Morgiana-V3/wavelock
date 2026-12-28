/** 解码手机整机画面的实时视频，始终只显示最新一帧。 */
import { onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { UsbInspectEventInfo } from '@/module/debug'

type Chunk = Extract<UsbInspectEventInfo, { type: 'video' }>

/** 待解码的帧超过约半秒时，重新取关键帧比继续追赶更快。 */
const maxQueue = 45

/** 录屏只在开头发一次关键帧，错过后需要重新开始。两次请求至少间隔这么久。 */
const askMs = 11_000

const usePhoneVideo = (options: {
  canvas: Ref<HTMLCanvasElement | undefined>
  onSize: (width: number, height: number) => void
  /** 解码出错或积压，需要主进程重新开始 */
  onLost: () => void
}) => {
  const isLive = ref(false)
  let decoder: VideoDecoder | undefined
  let latest: VideoFrame | undefined
  /** 正在显示的一帧。画面静止时没有新帧，预览大小变化后用它重画。 */
  let shown: VideoFrame | undefined
  /** 画布在屏幕上实际占用的像素宽度 */
  let targetWidth = 0
  let raf = 0
  let lostAt = 0
  let askedAt = 0
  let isWaiting = true
  let size = ''

  const clear = () => {
    cancelAnimationFrame(raf)
    raf = 0
    latest?.close()
    latest = undefined
    shown?.close()
    shown = undefined
    if (decoder && decoder.state !== 'closed') decoder.close()
    decoder = undefined
    isWaiting = true
  }

  const stop = () => {
    clear()
    size = ''
    isLive.value = false
  }

  const lose = () => {
    if (isWaiting) return
    clear()
    // 连续出错时放慢重试，避免反复重启手机录屏。
    const wait = Math.max(0, lostAt + 2000 - Date.now())
    lostAt = Date.now() + wait
    setTimeout(() => {
      if (isWaiting && isLive.value) options.onLost()
    }, wait)
  }

  const draw = () => {
    raf = 0
    const frame = latest ?? shown
    latest = undefined
    const canvas = options.canvas.value
    if (!frame) return
    if (canvas) {
      const { displayWidth: width, displayHeight: height } = frame
      // 直接缩放到屏幕实际像素。交给浏览器缩放画布会再损失一次清晰度，文字发糊。
      const drawWidth = Math.min(width, targetWidth || width)
      const drawHeight = Math.round((drawWidth * height) / width)
      if (canvas.width !== drawWidth || canvas.height !== drawHeight) {
        canvas.width = drawWidth
        canvas.height = drawHeight
      }
      const context = canvas.getContext('2d', { alpha: false, desynchronized: true })
      if (context) {
        context.imageSmoothingQuality = 'high'
        context.drawImage(frame, 0, 0, drawWidth, drawHeight)
      }
      if (size !== width + 'x' + height) {
        size = width + 'x' + height
        options.onSize(width, height)
      }
      isLive.value = true
    }
    if (shown !== frame) shown?.close()
    shown = frame
  }

  const observer = new ResizeObserver(([entry]) => {
    const next = entry?.devicePixelContentBoxSize[0]?.inlineSize
    if (!next || next === targetWidth) return
    targetWidth = next
    if (shown || latest) raf ||= requestAnimationFrame(draw)
  })
  watch(options.canvas, (canvas) => {
    observer.disconnect()
    if (canvas) observer.observe(canvas, { box: 'device-pixel-content-box' })
  })

  const open = (codec: string) => {
    clear()
    const next = new VideoDecoder({
      output: (frame) => {
        if (next !== decoder) return frame.close()
        latest?.close()
        latest = frame
        raf ||= requestAnimationFrame(draw)
      },
      error: () => {
        if (next === decoder) lose()
      }
    })
    next.configure({ codec, optimizeForLatency: true })
    decoder = next
    isWaiting = false
  }

  const push = (chunk: Chunk) => {
    if (chunk.start || (isWaiting && chunk.key)) {
      if (!chunk.codec) return
      open(chunk.codec)
    }
    if (isWaiting || !decoder) {
      // 画面被截图换下后，后续的帧都无法单独解码，不重新开始就会一直停住。
      const now = Date.now()
      if (now - Math.max(askedAt, lostAt) < askMs) return
      askedAt = now
      options.onLost()
      return
    }
    if (decoder.decodeQueueSize > maxQueue) return lose()
    decoder.decode(
      new EncodedVideoChunk({
        type: chunk.key ? 'key' : 'delta',
        timestamp: Math.round(performance.now() * 1000),
        data: chunk.data
      })
    )
  }

  onBeforeUnmount(() => {
    observer.disconnect()
    stop()
  })
  return { isLive, push, stop }
}

export { usePhoneVideo }
