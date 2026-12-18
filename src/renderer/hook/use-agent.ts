/** MCP 会话只由当前工作台授权。用户有草稿或正在操作弹窗时，Agent 不会接管界面。 */
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { AccessMode, AgentAnswer, AgentState, AgentTask, Navigation } from '@/module/mcp'
import { menu } from '@/renderer/tool/menu'
import { toast } from '@/renderer/component/Toast'
import { useHttps } from './use-https'
import { workbench } from '@/renderer/store/workbench'

type View = NonNullable<AgentAnswer['view']>
const useAgent = (current: () => View, navigate: (input: Navigation) => Promise<boolean>) => {
  const { syncAccess } = useHttps()
  const info = shallowRef<AgentState>()
  const prompt = shallowRef<AgentTask>()
  const isOpen = ref(false)
  const changing = ref(false)
  const change = async (mode: AccessMode, remember = info.value?.remember ?? false) => {
    if (changing.value) return
    changing.value = true
    try {
      const result = await window.wavelock.mcp({ kind: 'mode', mode, remember })
      if (result.success) info.value = result.data
      else toast(result.message)
    } finally {
      changing.value = false
    }
  }
  const open = () => {
    if (!info.value) return toast('请重启开发版以加载 Agent 接入。')
    isOpen.value = true
  }
  const answer = async (task: AgentTask, result: AgentAnswer['result']) => {
    await window.wavelock.mcp({ kind: 'answer', id: task.id, result, view: current() })
  }
  const decide = (accepted: boolean) => {
    const task = prompt.value
    if (!task) return
    prompt.value = undefined
    void answer(task, accepted ? 'ok' : 'denied')
  }
  const handle = async (task: AgentTask) => {
    if (task.action === 'inspect') return answer(task, 'ok')
    if (current().hasDraft) return answer(task, 'dirty')
    const busy = document.querySelector(
      task.allowMobile
        ? 'dialog[open]:not(.view--agent-dialog):not(:has(.view--mobile-connect))'
        : 'dialog[open]:not(.view--agent-dialog)'
    )
    if (menu.value || busy || !workbench.state.value || workbench.isBusy.value || changing.value)
      return answer(task, 'busy')
    if (task.action === 'confirm') {
      prompt.value = task
      return
    }
    if (task.navigation) {
      isOpen.value = false
      const found = await navigate(task.navigation)
      if (!found) return answer(task, 'missing')
    }
    return answer(task, 'ok')
  }
  // 开发时可能只热更新页面，旧版预加载脚本要在下次桌面启动时才会更新。
  let unsubscribe: (() => void) | undefined
  onMounted(() => {
    if (!window.wavelock.onMcp) return
    unsubscribe = window.wavelock.onMcp((event) => {
      if (event.type === 'applied') {
        if (event.action === 'browser_open' || event.action === 'mobile_start') {
          isOpen.value = false
          workbench.tab.value = 'network'
          if (event.action === 'mobile_start') void navigate({ panel: 'mobile' })
        } else if (event.action !== 'mobile_stop') {
          if (event.action === 'proxy_start') workbench.portError.value = ''
          if (event.action === 'https_set' || event.action === 'certificate') workbench.httpsError.value = ''
          syncAccess()
        }
      }
      if (event.type === 'state') info.value = event.state
      if (event.type === 'cancel' && prompt.value?.id === event.id) prompt.value = undefined
      if (event.type === 'task') void handle(event).catch(() => answer(event, 'busy'))
    })
    void window.wavelock.mcp({ kind: 'state' }).then((result) => {
      if (result.success) info.value = result.data
    })
  })
  onBeforeUnmount(() => {
    unsubscribe?.()
  })
  return { info, isOpen, open, change, changing, prompt, decide }
}
export { useAgent }
