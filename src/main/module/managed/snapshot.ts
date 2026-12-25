/** 把无障碍树压缩成适合 Agent 阅读的缩进文本，交互元素带 ref，供点击和填写定位。 */

type AxValue = { value?: unknown }
type AxNode = {
  nodeId: string
  ignored?: boolean
  role?: AxValue
  name?: AxValue
  value?: AxValue
  properties?: { name: string; value?: AxValue }[]
  childIds?: string[]
  backendDOMNodeId?: number
}

const interactive = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'checkbox',
  'radio',
  'combobox',
  'listbox',
  'option',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'switch',
  'slider',
  'spinbutton',
  'treeitem'
])
const noise = new Set([
  'generic',
  'none',
  'presentation',
  'InlineTextBox',
  'LineBreak',
  'RootWebArea',
  'paragraph'
])
const flags = ['checked', 'selected', 'expanded', 'disabled', 'required', 'invalid', 'focused', 'pressed']

const clip = (value: unknown, max: number) => {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > max ? text.slice(0, max) + '…' : text
}

const formatTree = (nodes: AxNode[], options: { maxNodes: number; interactiveOnly: boolean }) => {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const lines: string[] = []
  let count = 0
  let truncated = false
  const walk = (node: AxNode, depth: number, parentName: string) => {
    if (truncated) return
    const role = String(node.role?.value ?? '')
    const name = clip(node.name?.value, 120)
    let shown = false
    if (!node.ignored) {
      if (role === 'StaticText') {
        shown = !options.interactiveOnly && !!name && name !== parentName
        if (shown) lines.push('  '.repeat(depth) + '- text "' + name + '"')
      } else if (interactive.has(role) || (!options.interactiveOnly && name && !noise.has(role))) {
        const parts = ['- ' + role]
        if (name) parts.push('"' + name + '"')
        const value = clip(node.value?.value, 80)
        if (value && value !== name) parts.push('value="' + value + '"')
        for (const property of node.properties ?? [])
          if (flags.includes(property.name) && property.value?.value && property.value.value !== 'false')
            parts.push(
              property.value.value === true
                ? property.name
                : property.name + '=' + String(property.value.value)
            )
        if (node.backendDOMNodeId) parts.push('[ref=e' + node.backendDOMNodeId + ']')
        lines.push('  '.repeat(depth) + parts.join(' '))
        shown = true
      }
    }
    if (shown && ++count >= options.maxNodes) {
      truncated = true
      return
    }
    for (const id of node.childIds ?? []) {
      const child = byId.get(id)
      if (child) walk(child, shown ? depth + 1 : depth, shown ? name : parentName)
    }
  }
  const root = nodes.find((node) => node.role?.value === 'RootWebArea') ?? nodes[0]
  if (root) walk(root, 0, '')
  return { text: lines.join('\n'), nodes: count, truncated }
}

export type { AxNode }
export { formatTree }
