/** 工作台只在主动进入独立窗口时切换到网络请求，启停服务始终留在原页。 */
import { computed, ref, shallowRef } from 'vue'
import type { ExportKind } from '@/module/export'
import type { HttpsCommand } from '@/module/https'
import type { Command, Snapshot, Update } from '@/module/workbench'
import { toast } from '@/renderer/component/Toast'

type Tab = 'rules' | 'network'
const state = shallowRef<Snapshot>()
const tab = ref<Tab>('rules')
const exportKind = ref<ExportKind | null>(null)
const isBusy = ref(false)
const issue = ref('')
const portError = ref('')
const httpsError = ref('')
const isSettingsOpen = ref(false)
const isHttpsOpen = ref(false)
const target = computed(() => state.value?.target)
const requests = computed(() => state.value?.requests ?? [])
const rules = computed(() => state.value?.rules ?? [])

const apply = (next: Update) => {
  if (next.notice && next.notice !== state.value?.notice) {
    toast(next.notice)
  }
  state.value = {
    ...next,
    responseEdits: next.responseEdits ?? state.value?.responseEdits ?? [],
    ruleText: next.ruleText === undefined ? (state.value?.ruleText ?? null) : next.ruleText,
    rules: next.rules ?? state.value?.rules ?? []
  }
}

/** 先订阅再读取，避免重载期间漏掉完成事件。 */
const subscribe = () => {
  const unsubscribe = window.wavelock.subscribe(apply)
  void window.wavelock
    .snapshot()
    .then((result) => {
      if (result.success) {
        apply(result.data)
      } else {
        issue.value = result.message
      }
    })
    .catch(() => {
      issue.value = '无法连接桌面进程，请重新启动。'
    })
  return unsubscribe
}

/** 先提交文本草稿，再进行会读取或改动当前规则的操作。 */
type PrepareRules = (command: Command) => Promise<boolean>
let prepareRules: PrepareRules | undefined
const setRuleGuard = (guard?: PrepareRules) => {
  prepareRules = guard
}

/** 执行用户操作，失败时保留当前页面与草稿。 */
const run = async (command: Command, onError?: (message: string) => void) => {
  if (command.kind === 'window') {
    await window.wavelock.run(command)
    return true
  }
  if (
    prepareRules &&
    [
      'selectProfile',
      'createProfile',
      'deleteProfile',
      'save',
      'toggle',
      'delete',
      'importRules',
      'exportProfile',
      'startProxy',
      'systemProxy'
    ].includes(command.kind)
  ) {
    if (!(await prepareRules(command))) return false
  }
  if (isBusy.value) return false
  isBusy.value = true
  if (command.kind === 'https') httpsError.value = ''
  try {
    const result = await window.wavelock.run(command)
    if (!result.success) {
      if (result.code === 'EXPORT_CANCELLED') return false
      if (onError) {
        onError(result.message)
        return false
      }
      // 托管浏览器会顺带启动代理，端口冲突同样交给代理设置处理。
      if (command.kind === 'startProxy' || (command.kind === 'managed' && result.code === 'PORT_USED')) {
        portError.value = result.message
        isSettingsOpen.value = true
      } else if (command.kind === 'https') {
        httpsError.value = result.message
        if (!isHttpsOpen.value) toast(result.message)
      } else {
        toast(result.message)
      }
      return false
    }
    const updated = await window.wavelock.snapshot()
    if (updated.success) {
      apply(updated.data)
    }
    if (['startProxy', 'configure'].includes(command.kind)) portError.value = ''
    if (['start', 'demo'].includes(command.kind)) {
      tab.value = 'network'
    }
    return true
  } catch {
    toast('无法连接桌面进程，请重试。')
    return false
  } finally {
    isBusy.value = false
  }
}

/** 代理、规则与独立窗口可单独使用。 */
const selectTab = (value: Tab) => {
  tab.value = value
}

const runHttps = (operation: HttpsCommand) => run({ kind: 'https', operation })
const isInspecting = (origin: string) =>
  Boolean(state.value?.https.isEnabled && state.value.https.activeSites.includes(origin))

export type { Tab }
export const workbench = {
  state,
  tab,
  isBusy,
  issue,
  exportKind,
  portError,
  httpsError,
  isSettingsOpen,
  isHttpsOpen,
  runHttps,
  isInspecting,
  target,
  requests,
  rules,
  subscribe,
  run,
  setRuleGuard,
  selectTab
}
