/** 高影响操作在工作台逐次征得同意。提示文本由桌面生成，避免让客户端自拟确认文案。 */
import { folders } from '@/module/export'
import type { ToolCall } from '@/module/mcp'
import type { Command, Snapshot } from '@/module/workbench'

const actions = {
  createRoot: '创建本机调试根证书',
  checkCertificate: '检查证书信任状态',
  showCertificate: '查看证书',
  showCertificateManager: '打开系统证书管理器',
  installCertificate: '为当前用户安装并信任调试根证书',
  removeTrust: '撤销当前用户对调试根证书的信任',
  replaceRoot: '重建调试根证书，旧证书将失效',
  removeCertificate: '删除调试根证书和本地私钥',
  archiveDamagedCertificate: '归档受损的证书文件'
}
const contents = { rules: '规则原文', requests: '脱敏请求摘要', certificate: '公开证书' }

const confirmText = (call: ToolCall, state: Snapshot, command?: Command) => {
  switch (call.name) {
    case 'rules_text':
      return '向 Agent 返回当前环境的规则原文，可能包含私有地址、请求头和密钥。'
    case 'rules_write':
      return '将用以下内容替换当前环境的全部规则。\n\n' + (call.input.text || '（清空全部规则）')
    case 'profile_delete':
      return (
        '删除环境「' +
        (state.profiles.find((item) => item.id === call.input.id)?.name ?? '未知环境') +
        '」及其全部规则。'
      )
    case 'rule_delete':
      return (
        '删除第 ' +
        state.rules.find((rule) => rule.id === call.input.id)?.row?.start +
        ' 行规则。\n' +
        (state.rules.find((rule) => rule.id === call.input.id)?.row?.raw ?? '')
      )
    case 'proxy_stop':
      return '停止本机代理，断开当前连接，关闭 HTTPS 并恢复系统代理设置。'
    case 'system_proxy':
      return call.input.enabled
        ? '为当前用户开启系统代理，命中规则的域名将通过本机代理。'
        : '关闭系统代理并恢复之前的设置。'
    case 'https_set': {
      if (command?.kind !== 'https' || command.operation.kind !== 'enableHttps')
        return '关闭 HTTPS 调试，断开正在调试的 HTTPS 连接。'
      const { project, sites, followRules } = command.operation
      return [
        '允许调试选定站点的 HTTPS 请求和响应。',
        project,
        ...sites,
        followRules ? '跟随已启用的规则' : '仅指定站点'
      ]
        .filter(Boolean)
        .join('\n')
    }
    case 'certificate':
      return [actions[call.input.action], call.input.fingerprint].filter(Boolean).join('\n')
    case 'requests_clear':
      return '清空当前工作台的所有请求记录，操作无法撤销。'
    case 'browser_open':
      return '在独立调试窗口打开\n' + (call.input.url ?? '本地示例')
    case 'browser_stop':
      return '关闭独立窗口及手机共享，并清理关联请求记录。'
    case 'mobile_start':
      return '通过 ' + call.input.address + ' 向局域网共享当前本地项目。请只在可信网络中配对。'
    case 'export':
      return (
        '将' + contents[call.input.content] + '保存到' + folders[call.input.folder] + '。\n' + call.input.name
      )
    case 'recent_clear':
      return '清空最近访问的站点记录。'
    case 'open_local':
      return call.input.target === 'project' ? '在默认浏览器中打开本机项目。' : '打开浏览器扩展目录。'
    default:
      return ''
  }
}
export { confirmText }
