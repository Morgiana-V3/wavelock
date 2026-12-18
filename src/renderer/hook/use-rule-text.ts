/** 串行保存当前环境的规则草稿。只用主进程确认过的规则更新列表。 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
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
  const isDirty = computed(() => text.value !== saved.value)
  const issue = computed(() =>
    text.value.length > limit.settingsBytes ? { line: 1, message: '规则原文超过 8 MB。' } : undefined
  )
  const isClearing = computed(() => Boolean(isDirty.value && saved.value.trim() && !text.value.trim()))
  const drafts = new Map<string, string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<boolean> | undefined
  let writing: string | undefined

  const schedule = () => {
    clearTimeout(timer)
    if (
      !isDirty.value ||
      isComposing.value ||
      issue.value ||
      failure.value ||
      isClearing.value ||
      isBusy.value
    )
      return
    timer = setTimeout(() => void save(), 350)
  }

  const save = async (confirmClear = false): Promise<boolean> => {
    clearTimeout(timer)
    if (pending) {
      const success = await pending
      return success && (!isDirty.value || save(confirmClear))
    }
    const current = state.value
    if (!current || isComposing.value || issue.value || (isClearing.value && !confirmClear)) return false
    if (!isDirty.value) return true
    if (isBusy.value) return false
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
      return ok
    } finally {
      pending = undefined
      writing = undefined
      isSaving.value = false
      schedule()
    }
  }

  /** 切换环境时保留未写完的草稿。晚到的保存结果不能覆盖后来输入的内容。 */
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
      schedule()
    },
    { immediate: true, flush: 'sync' }
  )

  watch([isBusy, isComposing], schedule)

  const change = (value: string, immediate = false) => {
    text.value = value
    failure.value = ''
    schedule()
    if (immediate && !isBusy.value) void save()
  }

  workbench.setRuleGuard(async (command) => {
    if (!isDirty.value && !pending) return true
    if (command.kind === 'systemProxy' && !command.enabled) return true
    if (command.kind === 'selectProfile' && (issue.value || isClearing.value || failure.value)) return true
    if (await save()) return true
    toast('请先修正规则文本或还原草稿。')
    return false
  })
  onBeforeUnmount(() => {
    clearTimeout(timer)
    workbench.setRuleGuard()
  })

  const restore = () => change(saved.value)
  return { text, entries, isDirty, isSaving, issue, failure, isClearing, isComposing, save, change, restore }
}

export { useRuleText }
