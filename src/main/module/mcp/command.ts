/** 将已声明的工具映射到现有业务命令。没有通用 IPC、脚本、任意文件路径或窗口关闭入口。 */
import { problem } from '@/main/lib/result'
import type { Workbench } from '@/main/module/workbench'
import { getLocalProject, localSite, parseProject } from '@/module/https'
import type { ToolCall } from '@/module/mcp'
import { commandSchema, type Snapshot } from '@/module/workbench'
import { prepareEdit } from './rules'

const httpsCommand = (state: Snapshot, input: Extract<ToolCall, { name: 'https_set' }>['input']) => {
  if (!input.enabled) return { kind: 'https', operation: { kind: 'disableHttps' } }
  const current = state.https
  if (!state.proxy.isRunning) throw problem('NO_PROXY', '请先启动本机代理。')
  if (!current.certificate?.isTrusted) throw problem('TRUST_REQUIRED', '请先在工作台检查并信任调试证书。')
  if (input.project && !getLocalProject(input.project))
    throw problem('INVALID_PROJECT', '项目必须是本机 HTTP 地址。')
  const existing = current.manualSites.map((site) =>
    site === localSite && current.preview ? current.preview.target : site
  )
  const sites =
    input.sites ??
    (input.project ? existing.filter((site) => !getLocalProject(site) && site !== localSite) : existing)
  const parsed = parseProject([...sites, input.project ?? ''].join('\n'))
  if (parsed.error) throw problem('INVALID_SITES', parsed.error)
  return {
    kind: 'https',
    operation: {
      kind: 'enableHttps',
      sites: parsed.sites,
      project: parsed.local?.href,
      followRules: input.followRules ?? (current.isEnabled ? current.followsRules : !parsed.sites.length),
      clientTrust: false,
      fingerprint: current.certificate.fingerprint
    }
  }
}

const prepare = (workbench: Workbench, state: Snapshot, call: ToolCall): unknown => {
  switch (call.name) {
    case 'profile_create':
      return { kind: 'createProfile', name: call.input.name, isCopy: call.input.copyCurrent ?? false }
    case 'profile_select':
      return { kind: 'selectProfile', id: call.input.id }
    case 'profile_delete':
      return { kind: 'deleteProfile', id: call.input.id }
    case 'profile_rename':
      if (call.input.id !== state.activeId) throw problem('NO_PROFILE', '只能重命名当前环境。')
      return { kind: 'renameProfile', name: call.input.name }
    case 'rules_write':
    case 'rule_enabled':
    case 'rule_delete':
      return prepareEdit(workbench, state, call)
    case 'proxy_configure':
      if (!call.input.port && !call.input.scope) throw problem('INVALID_INPUT', '请指定端口或记录范围。')
      return {
        kind: 'configure',
        port: call.input.port ?? state.proxy.port,
        isRecordingAll: call.input.scope ? call.input.scope === 'all' : state.proxy.isRecordingAll
      }
    case 'proxy_start':
      return state.proxy.isRunning ? undefined : { kind: 'startProxy', isAutomatic: call.input.automatic }
    case 'proxy_stop':
      return { kind: 'stopProxy' }
    case 'system_proxy':
      return { kind: 'systemProxy', enabled: call.input.enabled }
    case 'https_set':
      return httpsCommand(state, call.input)
    case 'certificate': {
      const { action, fingerprint } = call.input
      if (
        ['installCertificate', 'removeTrust', 'replaceRoot', 'removeCertificate'].includes(action) &&
        (!fingerprint || fingerprint !== state.https.certificate?.fingerprint)
      )
        throw problem('STALE_CERTIFICATE', '请先用 wavelock_https_status 核对当前证书指纹。')
      return {
        kind: 'https',
        operation:
          fingerprint &&
          ['installCertificate', 'removeTrust', 'replaceRoot', 'removeCertificate'].includes(action)
            ? { kind: action, fingerprint }
            : { kind: action }
      }
    }
    case 'recording':
      return state.isPaused === call.input.paused ? undefined : { kind: 'pause' }
    case 'requests_clear':
      return { kind: 'clear' }
    case 'response_save':
      return { kind: 'saveFields', ...call.input }
    case 'response_remove':
      return { kind: 'removeFields', key: call.input.key }
    case 'browser_open':
      return call.input.url ? { kind: 'start', url: call.input.url } : { kind: 'demo' }
    case 'browser_control': {
      const action = call.input.action
      if (action === 'show' || action === 'reload') return { kind: action }
      if (!state.target?.hasWindow) throw problem('NO_TARGET', '请先打开独立窗口。')
      return state.target.isDevToolsOpen === (action === 'openDevTools') ? undefined : { kind: 'devTools' }
    }
    case 'browser_stop':
      return { kind: 'stop' }
    case 'mobile_start':
      return { kind: 'connect', address: call.input.address }
    case 'mobile_stop':
      return state.mobile ? { kind: 'disconnect' } : undefined
    case 'export': {
      const { content, folder, name } = call.input
      const destination = { folder, name }
      if (content === 'certificate')
        return { kind: 'https', operation: { kind: 'exportCertificate', destination } }
      return { kind: content === 'rules' ? 'exportProfile' : 'export', destination }
    }
    case 'recent_clear':
      return { kind: 'forget' }
    case 'open_local':
      return { kind: call.input.target === 'project' ? 'openProject' : 'openExtension' }
    default:
      throw problem('UNKNOWN_TOOL', '无效的工作台操作。')
  }
}

/** 校验完成后才进入前台确认，确认通过后重新核对版本及授权。 */
const prepareCommand = async (workbench: Workbench, state: Snapshot, call: ToolCall) => {
  const value = await prepare(workbench, state, call)
  if (value === undefined) return
  const result = commandSchema.safeParse(value)
  if (!result.success || result.data.kind === 'window')
    throw problem('INVALID_INPUT', '输入不符合工作台约束，请检查参数。')
  return result.data
}
export { prepareCommand }
