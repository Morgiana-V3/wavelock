/** 生成客户端可直接使用的接入配置。命令只包含公开的入口路径，授权由桌面管理。 */
import type { AgentState } from '@/module/mcp'

const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'"
const clientConfig = (config: AgentState['config']) => {
  const { command, args, env } = config
  const vars = Object.entries(env ?? {})
  const flags = vars.map(([key, value]) => '--env ' + quote(key + '=' + value))
  return {
    codex: ['codex mcp add wavelock', ...flags, '--', ...[command, ...args].map(quote)].join(' '),
    toml: [
      '[mcp_servers.wavelock]',
      'command = ' + JSON.stringify(command),
      'args = ' + JSON.stringify(args),
      ...vars.map(([key, value]) => 'env.' + key + ' = ' + JSON.stringify(value))
    ].join('\n'),
    json: JSON.stringify({ mcpServers: { wavelock: config } }, null, 2)
  }
}
export { clientConfig }
