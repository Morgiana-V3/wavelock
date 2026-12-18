/** 每个工作台独立持有当前快照。编辑预览不影响已经生效或正在传输的请求。 */
import { compile } from './compile'
import { resolve, type Query } from './match'
import { connectTunnel } from './connection'
import { send, upgrade } from './http'

const createEngine = () => {
  let source = ''
  let current = compile(source)
  let version = 0
  let draft: { text: string; compiled: ReturnType<typeof compile> } | undefined
  const snapshot = (text = source) => {
    if (text === source) return current
    if (text !== draft?.text) draft = { text, compiled: compile(text) }
    return draft.compiled
  }
  const match = (input: Query) => resolve(snapshot(input.text).lines, input)
  return {
    apply: async (text: string) => {
      if (text === source) return
      current = snapshot(text)
      draft = undefined
      source = text
      version++
    },
    close: () => {
      draft = undefined
      source = ''
      current = compile(source)
    },
    project: (text: string) => snapshot(text).rows,
    inspect: async (query: Query) => match(query).hits,
    match,
    send,
    upgrade,
    connectTunnel,
    get version() {
      return version
    }
  }
}

export type RuleEngine = ReturnType<typeof createEngine>
export { createEngine }
