/** 只在选中请求或该请求结束时读取正文，防止快速切换导致旧响应覆盖新详情。 */
import { ref, shallowRef, watch, type ComputedRef } from 'vue'
import type { Traffic, TrafficDetail, DetailSide } from '@/type/traffic'

/** 使用当前行的稳定标识和状态控制读取。 */
const useDetail = (current: ComputedRef<Traffic | undefined>, side: ComputedRef<DetailSide>) => {
  const detail = shallowRef<TrafficDetail>()
  const issue = ref('')
  watch(
    [() => current.value?.id, () => current.value?.status, () => current.value?.requestBodyReady, side],
    async ([id], _old, cleanup) => {
      let isCancelled = false
      cleanup(() => {
        isCancelled = true
      })
      detail.value = undefined
      issue.value = ''
      if (!id) return
      try {
        const reply = await window.wavelock.detail(id, side.value)
        if (isCancelled) return
        if (reply.success) {
          detail.value = reply.data
        } else {
          issue.value = reply.message
        }
      } catch {
        if (!isCancelled) {
          issue.value = '读取详情失败，请重新选择。'
        }
      }
    },
    { immediate: true }
  )
  return { detail, issue }
}

export { useDetail }
