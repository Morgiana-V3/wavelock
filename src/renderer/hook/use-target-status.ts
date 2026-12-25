/** 只在规则列表可见时刷新。切换环境后丢弃上一次查询的结果。 */
import { onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import type { TargetStatus } from '@/module/debug'
import { workbench } from '@/renderer/store/workbench'

const useTargetStatus = (showList: Ref<boolean>) => {
  const { state, tab } = workbench
  const targets = shallowRef<Record<string, TargetStatus>>({})
  const visible = ref(!document.hidden)
  const onVisibility = () => {
    visible.value = !document.hidden
  }
  document.addEventListener('visibilitychange', onVisibility)
  onBeforeUnmount(() => document.removeEventListener('visibilitychange', onVisibility))

  watch(
    [
      () => visible.value && showList.value && tab.value === 'rules',
      () => state.value?.activeId,
      () => state.value?.ruleRevision,
      () => state.value?.proxy.port
    ],
    ([shown, id], _, cleanup) => {
      targets.value = {}
      if (!shown || !id || !window.wavelock.debug) return
      let cancelled = false
      let timer: number
      const refresh = async () => {
        const result = await window.wavelock.debug({ kind: 'targets' }).catch(() => null)
        if (cancelled) return
        targets.value = result?.success ? (result.data.targets ?? {}) : {}
        if (result?.success && !Object.keys(targets.value).length) return
        timer = window.setTimeout(refresh, 5000)
      }
      cleanup(() => {
        cancelled = true
        window.clearTimeout(timer)
      })
      void refresh()
    },
    { immediate: true }
  )
  return targets
}
export { useTargetStatus }
