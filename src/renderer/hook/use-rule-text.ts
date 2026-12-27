/** 手动保存当前环境的规则草稿（Ctrl+S 或点击保存）。只用主进程确认过的规则更新列表。 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { until } from '@/renderer/tool/until'
import type { RuleLine } from '@/module/rule'
import { limit } from '@/config/limit'
import { workbench } from '@/renderer/store/workbench'
import { toast } from '@/renderer/component/Toast'

const useRuleText = () => {
  const { state, isBusy, run } = workbench
  const text = ref('')
  const saved = ref('')
  const entries = shallowRef<RuleLine[]>([])
  const failure = ref('')
  const isComposing = ref(false)
  const isSaving = ref(false)
  /** 列表开关引起的保存还没完成。期间不算用户的草稿，可以继续点其他开关。 */
  const isSwitching = ref(false)
  const isDirty = computed(() => text.value !== saved.value)
  const issue = computed(() =>
    text.value.length > limit.settingsBytes ? { line: 1, message: '规则原文超过 8 MB。' } : undefined
  )
  const isClearing = computed(() => Boolean(isDirty.value && saved.value.trim() && !text.value.trim()))
  const drafts = new Map<string, string>()
  let pending: Promise<boolean> | undefined
  let writing: string | undefined

  const save = async (confirmClear = false, notify = false): Promise<boolean> => {
    if (pending) {
      const success = await pending
      return success && (!isDirty.value || save(confirmClear, notify))
    }
    const current = state.value
    if (!current || isComposing.value || issue.value || (isClearing.value && !confirmClear)) return false
    if (!isDirty.value) return true
    if (isBusy.value) {
      await until(() => !isBusy.value)
      return save(confirmClear, notify)
    }
    failure.value = ''
    isSaving.value = true
    writing = text.value
    pending = run(
      {
        kind: 'editRules',
        profileId: current.activeId,
        revision: current.ruleRevision,
        text: writing
      },
      (message) => {
        if (text.value === writing) failure.value = message
      }
    )
    try {
      const ok = await pending
      if (!ok && !failure.value && text.value === writing && isDirty.value) failure.value = '未保存，请重试。'
      if (ok && notify) toast('规则已保存')
      return ok
    } finally {
      pending = undefined
      writing = undefined
      isSaving.value = false
    }
  }

  /** 切换环境时保留未保存的草稿，切回时自动恢复。 */
  watch(
    [() => state.value?.activeId, () => state.value?.ruleRevision],
    ([id], [oldId]) => {
      const current = state.value
      if (!id || !current) return
      const hasSwitched = id !== oldId
      if (hasSwitched && oldId && isDirty.value) drafts.set(oldId, text.value)
      const next = current.ruleText ?? ''
      const shouldSync = hasSwitched || (writing === undefined ? !isDirty.value : text.value === writing)
      saved.value = next
      if (shouldSync) text.value = drafts.get(id) ?? next
      drafts.delete(id)
      for (const key of drafts.keys()) {
        if (!current.profiles.some((profile) => profile.id === key)) drafts.delete(key)
      }
      if (hasSwitched) isComposing.value = false
      failure.value = ''
      entries.value = current.rules.map((rule, index) => ({ line: rule.row?.start ?? index + 1, rule }))
    },
    { immediate: true, flush: 'sync' }
  )

  const settle = async () => {
    const ok = await save()
    if (!ok || !isDirty.value) isSwitching.value = false
    return ok
  }
  const change = (value: string, immediate = false) => {
    if (!immediate) isSwitching.value = false
    else if (!isDirty.value) isSwitching.value = true
    text.value = value
    failure.value = ''
    if (immediate) void settle()
  }

  workbench.setRuleGuard(async (command) => {
    if (!isDirty.value && !pending) return true
    if (isSwitching.value && (await settle())) return true
    if (
      command.kind === 'selectProfile' ||
      command.kind === 'createProfile' ||
      command.kind === 'deleteProfile' ||
      command.kind === 'startProxy' ||
      command.kind === 'systemProxy'
    ) {
      return true
    }
    toast('当前规则有未保存的修改，请先按 Ctrl+S 保存或点击还原。')
    return false
  })
  onBeforeUnmount(() => {
    workbench.setRuleGuard()
  })

  const restore = () => {
    text.value = saved.value
    failure.value = ''
  }

  return {
    text,
    entries,
    isDirty,
    isSaving,
    isSwitching,
    issue,
    failure,
    isClearing,
    isComposing,
    save,
    change,
    restore
  }
}

export { useRuleText }
