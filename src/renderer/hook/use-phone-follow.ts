/** 跟随手机：定时查看手机前台的 App 和网页，变化时通知界面切换。 */
import { onBeforeUnmount, ref, watch } from 'vue'
import type { PhoneFront } from '@/module/debug'

/** 两次查询之间的间隔 */
const intervalMs = 1500

const usePhoneFollow = (options: {
  /** 当前手机，为空时不查询 */
  serial: () => string | undefined
  onChange: (front: PhoneFront) => Promise<void>
}) => {
  const front = ref<PhoneFront>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let run = 0
  let lastKey = ''

  const check = async (serial: string, token: number) => {
    const reply = await window.wavelock.debug({ kind: 'usbFront', serial })
    if (token !== run) return

    // 查询失败或手机在桌面时保持现状。
    const next = reply.success ? reply.data.usbFront : undefined
    if (next) {
      front.value = next
      const key = [next.app, next.canDebug, next.socket, next.targetId].join('\n')
      // 只在手机上有变化时切换，用户在电脑上手动选的网页不会被抢回来。
      if (key !== lastKey) {
        lastKey = key
        await options.onChange(next)
      }
    }
    if (token === run) timer = setTimeout(() => void check(serial, token), intervalMs)
  }

  const stop = () => {
    run++
    clearTimeout(timer)
    lastKey = ''
    front.value = undefined
  }

  /** 网页断开后，下次查询时重新接入。 */
  const reset = () => {
    lastKey = ''
  }

  watch(
    options.serial,
    (serial) => {
      stop()
      if (serial) void check(serial, run)
    },
    { immediate: true }
  )
  onBeforeUnmount(stop)

  return { front, reset }
}

export { usePhoneFollow }
