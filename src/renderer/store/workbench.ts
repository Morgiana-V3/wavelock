/** 工作台的共享状态与操作队列。启停服务和修改设置都留在原页。 */
import { computed, ref, shallowRef } from 'vue'
import type { ExportKind } from '@/module/export'
import type { HttpsCommand } from '@/module/https'
import type { Command, Snapshot, Update } from '@/module/workbench'
import { toast } from '@/renderer/component/Toast'
import { keepRows } from '@/renderer/tool/stable'

type Tab = 'rules' | 'network' | 'browser' | 'mobile'
const state = shallowRef<Snapshot>()
const tab = ref<Tab>('rules')
const exportKind = ref<ExportKind | null>(null)
const isBusy = ref(false)
const issue = ref('')
const portError = ref('')
const httpsError = ref('')
const isSettingsOpen = ref(false)
const isHttpsOpen = ref(false)
const requests = computed(() => state.value?.requests ?? [])
const rules = computed(() => state.value?.rules ?? [])

/** 简单开关点下去先在界面上生效。主进程确认前，收到的更新都要补上这些还没完成的选择。 */
type Choice = (snapshot: Snapshot) => Snapshot
const choices = new Set<Choice>()
const choose = (command: Command): Choice | undefined => {
  const current = state.value
  if (!current) return
  if (command.kind === 'pause') {
    const isPaused = !current.isPaused
    return (snapshot) => ({ ...snapshot, isPaused })
  }
  if (command.kind !== 'toggle') return
  const rule = current.rules.find((item) => item.id === command.id)
  if (!rule) return
  const isEnabled = !rule.isEnabled
  return (snapshot) => ({
    ...snapshot,
    rules: snapshot.rules.map((item) => (item.id === command.id ? { ...item, isEnabled } : item))
  })
}
let actual: Snapshot | undefined
const show = () => {
  if (actual) state.value = [...choices].reduce((snapshot, choice) => choice(snapshot), actual)
}

const apply = (next: Update) => {
  if (next.notice && next.notice !== state.value?.notice) {
    toast(next.notice)
  }
  actual = {
    ...next,
    requests: keepRows(actual?.requests ?? [], next.requests),
    responseEdits: next.responseEdits ?? actual?.responseEdits ?? [],
    ruleText: next.ruleText === undefined ? (actual?.ruleText ?? null) : next.ruleText,
    rules: next.rules ?? actual?.rules ?? []
  }
  show()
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
      issue.value = 'WAVELOCK 没有响应，请重新启动。'
    })
  return unsubscribe
}

/** 先提交文本草稿，再进行会读取或改动当前规则的操作。 */
type PrepareRules = (command: Command) => Promise<boolean>
let prepareRules: PrepareRules | undefined
const setRuleGuard = (guard?: PrepareRules) => {
  prepareRules = guard
}

/** 连续操作按顺序执行，不会因为上一项还没完成而被丢掉。重复提交同一操作时只执行一次。 */
let queue: Promise<unknown> = Promise.resolve()
let count = 0
const waiting = new Set<string>()
const enqueue = (command: Command, onError?: (message: string) => void) => {
  const key = command.kind === 'toggle' ? undefined : JSON.stringify(command)
  if (key && waiting.has(key)) return Promise.resolve(false)
  if (key) waiting.add(key)
  const choice = choose(command)
  if (choice) {
    choices.add(choice)
    show()
  }
  count++
  isBusy.value = true
  const task = queue.then(() => execute(command, onError))
  queue = task.finally(() => {
    if (key) waiting.delete(key)
    if (choice) {
      choices.delete(choice)
      show()
    }
    isBusy.value = --count > 0
  })
  return queue as Promise<boolean>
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
      'addLogRules',
      'exportProfile',
      'startProxy',
      'systemProxy'
    ].includes(command.kind)
  ) {
    if (!(await prepareRules(command))) return false
  }
  return enqueue(command, onError)
}

const execute = async (command: Command, onError?: (message: string) => void) => {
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
    return true
  } catch {
    toast('WAVELOCK 没有响应，请重试。')
    return false
  }
}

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
  requests,
  rules,
  subscribe,
  run,
  setRuleGuard,
  selectTab
}
