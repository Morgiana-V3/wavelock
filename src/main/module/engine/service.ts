/** 每个工作台独立持有当前快照。编辑预览不影响已经生效或正在传输的请求。 */
import { compile } from './compile'
import { resolve, type Query } from './match'
import { connectTunnel } from './connection'
import { send, upgrade } from './http'
import { createOutput, type Output } from './save'
import { createPages } from './pages'
import { startPlugin, type Plugin } from './plugin'

const createEngine = () => {
  const pages = createPages()
  const plugins = new Map<string, Plugin>()
  const build = (text: string) => compile(text, undefined, undefined, plugins)
  let output: Output | undefined
  const setOutput = (path?: string, original = false) => {
    if (output) output.active = false
    output = path ? createOutput(path, original) : undefined
  }
  let source = ''
  let current = build(source)
  let version = 0
  let draft: { text: string; compiled: ReturnType<typeof compile> } | undefined
  const snapshot = (text = source) => {
    if (text === source) return current
    if (text !== draft?.text) draft = { text, compiled: build(text) }
    return draft.compiled
  }
  const match = (input: Query) => resolve(snapshot(input.text).lines, input)
  let pluginRevision = 0
  const unload = (name?: string) => {
    pluginRevision++
    for (const [key, plugin] of plugins) {
      if (name && key !== name) continue
      plugin.close()
      plugins.delete(key)
    }
    draft = undefined
    current = build(source)
    version++
  }
  return {
    loadPlugin: async (directory: string) => {
      const revision = pluginRevision
      const plugin = await startPlugin(directory)
      if (revision !== pluginRevision) {
        plugin.close()
        throw new Error('插件加载期间环境已切换')
      }
      plugins.get(plugin.name)?.close()
      plugins.set(plugin.name, plugin)
      draft = undefined
      current = build(source)
      version++
    },
    unload,
    get plugins() {
      return [...plugins.keys()]
    },
    apply: async (text: string) => {
      if (text === source) return
      current = snapshot(text)
      draft = undefined
      source = text
      version++
      // 改规则后仍然命中的网页继续记录，不用重新打开。
      pages.keep((href) =>
        resolve(current.lines, { url: href, method: 'GET', headers: { accept: 'text/html' } })
      )
    },
    close: () => {
      pages.clear()
      setOutput()
      draft = undefined
      source = ''
      unload()
    },
    project: (text: string) => snapshot(text).rows,
    get ruleIssues() {
      return current.issues
    },
    inspect: async (query: Query) => match(query).hits,
    match,
    pages,
    send: (url: URL, input: Parameters<typeof send>[1]) =>
      send(url, {
        ...input,
        plan: { ...input.plan, directory: input.directory ?? input.plan.directory },
        output
      }),
    setOutput,
    get output() {
      return output
    },
    upgrade,
    connectTunnel,
    get version() {
      return version
    }
  }
}

export type RuleEngine = ReturnType<typeof createEngine>
export { createEngine }
