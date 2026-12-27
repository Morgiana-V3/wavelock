/** 把鼠标在手机画面上的动作实时变成手指按下、移动和抬起。 */
import { onBeforeUnmount } from 'vue'

type Point = { x: number; y: number }
type Input =
  | ({ inputKind: 'down' | 'move' | 'up' | 'cancel' } & Point)
  | ({ inputKind: 'wheel'; deltaX: number; deltaY: number } & Point)

/** 停止滚动多久后抬起手指 */
const wheelIdleMs = 120
/** 移动超过画面高度的这个比例算滑动，按住超过这个时间算长按 */
const swipeRatio = 0.02
const holdMs = 500

const usePhoneTouch = (options: {
  size: () => { width: number; height: number }
  /** 网页模式支持滚轮事件，整机画面只能用手指拖动代替 */
  hasWheel: () => boolean
  send: (input: Input) => void
  /** 一次完整的操作，时间取手指按下的时刻 */
  onAction?: (label: '点击' | '长按' | '滑动', at: number) => void
}) => {
  let start = { x: 0, y: 0, at: 0 }
  let isSwipe = false
  let wheelAt = 0
  let finger: number | undefined
  let last: Point = { x: 0, y: 0 }
  let wheel: Point | undefined
  let wheelTimer: ReturnType<typeof setTimeout> | undefined

  const map = (event: MouseEvent) => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const { width, height } = options.size()
    if (!rect.width || !rect.height || !width || !height) return
    const limit = (value: number, max: number) => Math.round(Math.max(0, Math.min(max - 1, value)))
    return {
      x: limit(((event.clientX - rect.left) / rect.width) * width, width),
      y: limit(((event.clientY - rect.top) / rect.height) * height, height),
      scale: height / rect.height
    }
  }

  /** 用取消代替抬起，滚动很短时不会被手机当成点击。 */
  const liftWheel = () => {
    clearTimeout(wheelTimer)
    if (wheel) options.send({ inputKind: 'cancel', ...wheel })
    wheel = undefined
  }

  const onDown = (event: PointerEvent) => {
    const point = map(event)
    if (event.button !== 0 || finger !== undefined || !point) return
    liftWheel()
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    finger = event.pointerId
    last = { x: point.x, y: point.y }
    start = { ...last, at: Date.now() }
    isSwipe = false
    options.send({ inputKind: 'down', ...last })
  }

  const onMove = (event: PointerEvent) => {
    const point = finger === event.pointerId && map(event)
    if (!point || (point.x === last.x && point.y === last.y)) return
    last = { x: point.x, y: point.y }
    if (Math.hypot(last.x - start.x, last.y - start.y) > options.size().height * swipeRatio) isSwipe = true
    options.send({ inputKind: 'move', ...last })
  }

  const release = (inputKind: 'up' | 'cancel') => {
    if (finger === undefined) return
    finger = undefined
    options.send({ inputKind, ...last })
  }

  const onUp = (event: PointerEvent) => {
    if (finger !== event.pointerId) return
    onMove(event)
    release('up')
    options.onAction?.(isSwipe ? '滑动' : Date.now() - start.at >= holdMs ? '长按' : '点击', start.at)
  }

  const onCancel = (event: PointerEvent) => {
    if (finger === event.pointerId) release('cancel')
  }

  const onWheel = (event: WheelEvent) => {
    const point = map(event)
    if (!point || finger !== undefined) return
    // 一次滚动会连续触发很多次，停顿后才算新的操作。
    const now = Date.now()
    if (now - wheelAt > holdMs) options.onAction?.('滑动', now)
    wheelAt = now
    const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 400 : 1
    const deltaX = -event.deltaX * unit
    const deltaY = -event.deltaY * unit
    if (options.hasWheel()) {
      options.send({ inputKind: 'wheel', x: point.x, y: point.y, deltaX, deltaY })
      return
    }
    // 起点避开屏幕边缘，否则会触发系统的返回、通知栏等手势。
    const { width, height } = options.size()
    const clamp = (value: number, max: number) =>
      Math.round(Math.max(max * 0.12, Math.min(max * 0.88, value)))
    const begin = { x: clamp(point.x, width), y: clamp(point.y, height) }
    if (!wheel) {
      wheel = begin
      options.send({ inputKind: 'down', ...wheel })
    }
    const next = {
      x: clamp(wheel.x + deltaX * point.scale, width),
      y: clamp(wheel.y + deltaY * point.scale, height)
    }
    options.send({ inputKind: 'move', ...next })
    // 手指已到边缘时抬起，下一次滚动从指针处重新按下。
    const isStuck = next.x === wheel.x && next.y === wheel.y
    wheel = next
    if (isStuck) return liftWheel()
    clearTimeout(wheelTimer)
    wheelTimer = setTimeout(liftWheel, wheelIdleMs)
  }

  const stop = () => {
    liftWheel()
    release('cancel')
  }

  onBeforeUnmount(stop)
  return { onDown, onMove, onUp, onCancel, onWheel, stop }
}

export { usePhoneTouch }
