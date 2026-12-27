/** 录制事件的界面文案，以及交给 Agent 的读取说明。 */
import { ref, watch } from 'vue'
import type { TraceElement, TraceEvent, TraceInfo } from '@/module/trace'

const shotsKey = 'wavelock.trace.shots'
const readShots = () => {
  try {
    return localStorage.getItem(shotsKey) === 'on'
  } catch {
    return false
  }
}
/** 录制时是否截图，两处录制按钮共用。 */
const hasShots = ref(readShots())
watch(hasShots, (value) => {
  try {
    localStorage.setItem(shotsKey, value ? 'on' : 'off')
  } catch {
    // 存储受限时只在本次运行内生效。
  }
})

/** 录制里的时长统一写成分:秒，超过一小时才显示小时。 */
const formatClock = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000))
  const pad = (value: number) => String(value).padStart(2, '0')
  const hours = Math.floor(total / 3600)
  return (hours ? hours + ':' : '') + pad(Math.floor(total / 60) % 60) + ':' + pad(total % 60)
}

const nameElement = ({ name, placeholder, hint, near, selector }: TraceElement) => {
  if (name) return '「' + name + '」'
  if (placeholder) return '输入框（占位文字「' + placeholder + '」）'
  const label = '「' + (hint ?? selector) + '」'
  return near ? label + '（在「' + near + '」附近）' : label
}
const getTargetName = (event: TraceEvent) => (event.target ? nameElement(event.target) : '')
const getSwipe = ({ dx = 0, dy = 0 }: TraceEvent) =>
  Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? '向右' : '向左') : dy > 0 ? '向下' : '向上'

const describeEvent = (event: TraceEvent): { label: string; text: string } => {
  const name = getTargetName(event)
  switch (event.type) {
    case 'click':
      if (event.checked !== undefined) return { label: event.checked ? '勾选' : '取消勾选', text: name }
      return { label: event.button === 'right' ? '右键' : event.button ? '中键' : '点击', text: name }
    case 'input':
      return { label: '输入', text: name + ' ' + (event.masked ? '已隐藏' : (event.value ?? '')) }
    case 'key':
      return { label: '按键', text: event.key ?? '' }
    case 'scroll':
      return { label: '滚动', text: (name ? name + ' ' : '') + '到 ' + (event.y ?? 0) + 'px' }
    case 'swipe':
      return { label: '滑动', text: getSwipe(event) + ' ' + name }
    case 'drag':
      return {
        label: '拖动',
        text: name + (event.to ? ' 到 ' + nameElement(event.to) : '')
      }
    case 'navigate':
      return { label: '打开', text: event.url ?? '' }
    case 'dialog':
      return {
        label: '对话框',
        text:
          (event.text ?? '') + (event.accepted === undefined ? '' : event.accepted ? ' · 确定' : ' · 取消')
      }
    case 'request': {
      const url = URL.parse(event.url ?? '')
      return { label: event.method ?? '请求', text: url ? url.pathname + url.search : (event.url ?? '') }
    }
    case 'console':
      return {
        label: event.level === 'error' ? '报错' : event.level === 'warning' ? '警告' : '日志',
        text: (event.text ?? '') + (event.count ? '（' + event.count + ' 次）' : '')
      }
  }
}

const getPrompt = (trace: TraceInfo, folder: string) =>
  [
    '我用 WAVELOCK 录制了一次' +
      (trace.source === 'phone' ? '手机网页' : '浏览器') +
      '操作「' +
      trace.name +
      '」。',
    '请先用 wavelock_trace_read 读取时间线（id：' +
      trace.id +
      '），再用 wavelock_trace_detail 查看需要的请求正文。',
    '没有这两个工具时，直接读文件夹：' + folder
  ].join('\n')

export { describeEvent, formatClock, getPrompt, hasShots }
