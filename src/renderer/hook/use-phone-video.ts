/** 解码手机整机画面的实时视频，始终只显示最新一帧。 */
import { onBeforeUnmount, ref, type Ref } from 'vue'
import type { UsbInspectEventInfo } from '@/module/debug'

type Chunk = Extract<UsbInspectEventInfo, { type: 'video' }>

/** 待解码的帧超过约半秒时，重新取关键帧比继续追赶更快。 */
const maxQueue = 45

const usePhoneVideo = (options: {
  canvas: Ref<HTMLCanvasElement | undefined>
  onSize: (width: number, height: number) => void
  /** 解码出错或积压，需要主进程重新开始 */
  onLost: () => void
}) => {
  const isLive = ref(false)
  let decoder: VideoDecoder | undefined
  let latest: VideoFrame | undefined
  let raf = 0
  let lostAt = 0
  let isWaiting = true
  let size = ''

  const clear = () => {
    cancelAnimationFrame(raf)
    raf = 0
    latest?.close()
    latest = undefined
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
    const frame = latest
    latest = undefined
    const canvas = options.canvas.value
    if (!frame) return
    if (canvas) {
      const { displayWidth: width, displayHeight: height } = frame
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
      }
      canvas.getContext('2d', { alpha: false, desynchronized: true })?.drawImage(frame, 0, 0)
      if (size !== width + 'x' + height) {
        size = width + 'x' + height
        options.onSize(width, height)
      }
      isLive.value = true
    }
    frame.close()
  }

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
    if (isWaiting || !decoder) return
    if (decoder.decodeQueueSize > maxQueue) return lose()
    decoder.decode(
      new EncodedVideoChunk({
        type: chunk.key ? 'key' : 'delta',
        timestamp: Math.round(performance.now() * 1000),
        data: chunk.data
      })
    )
  }

  onBeforeUnmount(stop)
  return { isLive, push, stop }
}

export { usePhoneVideo }
