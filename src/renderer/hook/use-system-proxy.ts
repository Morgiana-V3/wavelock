/** 侧栏和接入设置共用系统代理开关，自动启动监听，只有明确开启时才切换 Windows。 */
import { computed } from 'vue'
import { needsWindow } from '@/module/rule'
import { toast } from '@/renderer/component/Toast'
import { workbench } from '@/renderer/store/workbench'
import { useHttps } from './use-https'

const { state, isBusy, rules, run } = workbench
const system = computed(() => state.value?.proxy.system)
const isSystem = computed(() => Boolean(system.value))
const systemTip = computed(() => {
  if (!system.value)
    return '系统代理 · 自动启动本机代理，仅接入规则域名。适用于跟随 Windows 代理的浏览器和游戏内网页。'
  const text = system.value === 'manual' ? '其他域名沿用原手动代理和例外列表' : '其他域名直连'
  return '已接入规则域名。' + text + '。关闭开关或退出时恢复原设置。'
})

const toggleSystem = async () => {
  if (!state.value || isBusy.value) return false
  if (isSystem.value) return run({ kind: 'systemProxy', enabled: false })
  const { startProxy, stopProxy } = useHttps()
  const running = state.value.proxy.isRunning
  if (!running && !(await startProxy())) return false
  if (!(await run({ kind: 'systemProxy', enabled: true }))) {
    if (!running && !state.value.https.isEnabled) await stopProxy()
    return false
  }
  if (!state.value.https.isEnabled && rules.value.some((rule) => rule.isEnabled && needsWindow(rule))) {
    toast('已按规则分流。要让 HTTPS 请求按路径生效，请打开「允许 HTTPS」。')
  }
  return true
}
export const useSystemProxy = () => ({ isSystem, systemTip, toggleSystem })
