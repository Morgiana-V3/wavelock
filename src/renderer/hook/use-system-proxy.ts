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
    return '系统代理 · 让浏览器和游戏内网页经过 WAVELOCK\n只接入规则里的域名和「HTTPS 范围」里的站点，其他网站不受影响'
  const text = system.value === 'manual' ? '其他网站仍使用原来的代理' : '其他网站直接访问'
  return '已接入规则里的域名和「HTTPS 范围」里的站点。\n' + text + '，关闭或退出时恢复原设置'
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
    toast('系统代理已开启。有规则需要解密 HTTPS 才能完整生效，请打开「允许 HTTPS」。')
  }
  return true
}
export const useSystemProxy = () => ({ isSystem, systemTip, toggleSystem })
