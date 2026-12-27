<template>
  <div
    ref="container"
    class="view--rule-editor"
    @contextmenu="editorMenu"
    :class="{ 'is-invalid': errorLine }"
  ></div>
</template>
<script lang="ts" setup>
/** 保留代码编辑器的光标、撤销栈和输入法合成状态。列表操作也通过同一个文档完成。 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Annotation, EditorState, StateEffect, type Range, type Text } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  keymap,
  lineNumbers,
  placeholder,
  ViewPlugin,
  type ViewUpdate
} from '@codemirror/view'
import {
  defaultKeymap,
  history,
  historyKeymap,
  isolateHistory,
  undo,
  redo,
  undoDepth,
  redoDepth,
  copyLineDown,
  selectAll
} from '@codemirror/commands'
import {
  CircleHelp,
  ClipboardPaste,
  Copy,
  CopyPlus,
  MessageSquareCode,
  Redo2,
  ScanSearch,
  Scissors,
  TextSelect,
  Undo2
} from 'lucide-vue-next'
import { openMenu, copyItem } from '@/renderer/tool/menu'
import { pasteText } from '@/renderer/tool/input-menu'
import { copy } from '@/renderer/tool/copy'
import { setComment, type Rule, type RuleLine } from '@/module/rule'

const props = defineProps<{
  text: string
  entries: RuleLine[]
  errorLine?: number
  previews?: Map<number, { tip: string; warning: string }>
  issues?: Record<number, string>
}>()
const emit = defineEmits<{
  change: [value: string, immediate: boolean]
  focusLine: [number: number | null]
  composing: [value: boolean]
  save: []
  check: [rule: Rule]
  help: []
}>()
const container = ref<HTMLElement>()
let editor: EditorView | undefined
const refresh = StateEffect.define<void>()
const fromList = Annotation.define<boolean>()
const fromSnapshot = Annotation.define<boolean>()
const mutedLine = Decoration.line({ class: 'is-comment' })
const problemLine = Decoration.line({ class: 'is-error' })

const pattern = Decoration.mark({ class: 'rule-pattern' })
const target = Decoration.mark({ class: 'rule-target' })
const directive = Decoration.mark({ class: 'rule-directive' })
const modifier = Decoration.mark({ class: 'rule-modifier' })
const comment = Decoration.mark({ class: 'is-comment' })

/** 沿用列表的解析结果，支持地址在前、多匹配条件和多行语句。 */
const rulesByLine = computed(() => {
  const index = new Map<number, Rule>()
  for (const { rule, line } of props.entries) {
    const end = rule.row?.end ?? line
    for (let number = line; number <= end; number++) index.set(number, rule)
  }
  return index
})

const highlight = (ranges: Range<Decoration>[], rule: Rule, text: string, offset: number) => {
  const row = rule.row
  for (const match of text.matchAll(/[^\s#]+|#.*/g)) {
    const word = match[0]
    const from = offset + match.index
    const to = from + word.length
    if (word.startsWith('#')) {
      ranges.push(comment.range(from, to))
    } else if (row ? row.patterns.includes(word) : word === rule.site) {
      ranges.push(pattern.range(from, to))
    } else if (row?.filters.includes(word) || row?.props.includes(word)) {
      ranges.push(modifier.range(from, to))
    } else if (!row || row.operators.includes(word)) {
      const prefix = word.indexOf('://')
      if (prefix < 0 || /^(https?|wss?):\/\//i.test(word)) {
        ranges.push(target.range(from, to))
      } else {
        const value = from + prefix + 3
        ranges.push(directive.range(from, value))
        if (value < to && /^x?(?:host|socks|(?:https?-)?proxy):\/\//i.test(word)) {
          ranges.push(target.range(value, to))
        }
      }
    }
  }
}

/** 只标记视口里的行，长响应不创建逐字符节点。 */
const decorate = (view: EditorView) => {
  const ranges: Range<Decoration>[] = []
  const doc = view.state.doc
  const start = doc.lineAt(view.viewport.from).number
  const end = doc.lineAt(view.viewport.to).number
  for (let number = start; number <= end; number++) {
    const line = doc.line(number)
    const rule = rulesByLine.value.get(number)
    const preview = props.previews?.get(rule?.row?.start ?? number)
    const issue = props.issues?.[number]
    const tip = issue ? '本行未执行 · ' + issue : preview?.tip
    if (tip) {
      ranges.push(
        Decoration.line({
          class: issue || preview?.warning ? 'has-warning' : '',
          attributes: { 'data-tip': tip, 'data-rule-preview': '' }
        }).range(line.from)
      )
    }
    if (number === props.errorLine) ranges.push(problemLine.range(line.from))
    if (/^\s*#/.test(line.text)) {
      ranges.push(mutedLine.range(line.from))
      continue
    }
    if (rule) highlight(ranges, rule, line.text, line.from)
  }
  return Decoration.set(ranges)
}

const decorations = ViewPlugin.define(
  (view) => ({
    decorations: decorate(view),
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.transactions.some((tr) => tr.effects.some((effect) => effect.is(refresh)))
      ) {
        this.decorations = decorate(update.view)
      }
    }
  }),
  { decorations: (plugin) => plugin.decorations }
)

/** 只改变行首，选区和先前的缩进都继续有效。 */
const changeLines = (view: EditorView, numbers: number[], disabled: boolean, immediate: boolean) => {
  const changes = numbers.flatMap((number) => {
    const line = view.state.doc.line(number)
    const updated = setComment(line.text, disabled)
    if (updated === line.text) return []
    const pos = line.from + (line.text.match(/^\s*/)?.[0].length ?? 0)
    return disabled
      ? [{ from: pos, insert: '# ' }]
      : [{ from: pos, to: pos + line.length - updated.length, insert: '' }]
  })
  if (changes.length) {
    view.dispatch({
      changes,
      annotations: [isolateHistory.of('full'), fromList.of(immediate)],
      userEvent: 'input.comment'
    })
  }
  return true
}

const commentLines = (view: EditorView) => {
  const { doc, selection } = view.state
  const range = selection.main
  const first = doc.lineAt(range.from).number
  const last = doc.lineAt(Math.max(range.from, range.to - 1)).number
  const numbers = []
  for (let i = first; i <= last; i++) {
    const value = doc.line(i).text.trim()
    if (value && !value.startsWith('##')) numbers.push(i)
  }
  const disabled = numbers.some((line) => !/^\s*#/.test(doc.line(line).text))
  const selected = disabled ? numbers.filter((line) => !/^\s*#/.test(doc.line(line).text)) : numbers
  return { selected, disabled }
}
const toggleSelection = (view: EditorView) => {
  const { selected, disabled } = commentLines(view)
  return changeLines(view, selected, disabled, false)
}

/** 选区内点击时保留原选区。点在其他行或行号区时，以右键所在行作为目标。 */
const editorMenu = (event: MouseEvent) => {
  const view = editor
  if (!view || view.composing) return
  const before = view.state.selection.main
  const pos =
    event.clientX || event.clientY
      ? view.posAtCoords({ x: event.clientX, y: event.clientY }, false)
      : before.head
  if (pos < before.from || pos > before.to) view.dispatch({ selection: { anchor: pos } })
  view.focus()
  const { doc, selection } = view.state
  const { from, to, empty } = selection.main
  const line = doc.lineAt(pos)
  const rule = rulesByLine.value.get(line.number)
  const { selected, disabled } = commentLines(view)
  const selectedText = doc.sliceString(from, to)
  const unchanged = () => editor === view && view.dom.isConnected && doc === view.state.doc
  const command = (action: (target: EditorView) => boolean) => {
    if (!unchanged()) return
    view.focus()
    action(view)
  }
  const replace = (value: string, cut = false) => {
    if (!unchanged()) return
    view.focus()
    const insert = view.state.toText(value)
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      annotations: isolateHistory.of('full'),
      userEvent: cut ? 'delete.cut' : 'input.paste',
      scrollIntoView: true
    })
  }
  const paste = async () => {
    if (!unchanged()) return
    view.focus()
    if (!document.execCommand('paste')) await pasteText(replace)
  }
  openMenu(
    event,
    '规则文本',
    [
      {
        label: '撤销',
        icon: Undo2,
        shortcut: 'Ctrl+Z',
        disabled: !undoDepth(view.state),
        run: () => command(undo)
      },
      {
        label: '重做',
        icon: Redo2,
        shortcut: 'Ctrl+Y',
        disabled: !redoDepth(view.state),
        run: () => command(redo)
      }
    ],
    [
      !empty && {
        label: '剪切',
        icon: Scissors,
        shortcut: 'Ctrl+X',
        run: async () => {
          if (await copy(selectedText, '已剪切')) replace('', true)
        }
      },
      empty
        ? copyItem('复制当前行', line.text)
        : { label: '复制', icon: Copy, shortcut: 'Ctrl+C', run: () => copy(selectedText) },
      { label: '粘贴', icon: ClipboardPaste, shortcut: 'Ctrl+V', run: paste },
      {
        label: '全选',
        icon: TextSelect,
        shortcut: 'Ctrl+A',
        disabled: !doc.length,
        run: () => command(selectAll)
      }
    ],
    [
      {
        label: disabled ? (empty ? '注释当前行' : '注释所选行') : '取消注释',
        icon: MessageSquareCode,
        shortcut: 'Ctrl+/',
        disabled: !selected.length,
        run: () => command(toggleSelection)
      },
      {
        label: empty ? '向下复制当前行' : '向下复制所选行',
        icon: CopyPlus,
        disabled: !doc.length,
        run: () => command(copyLineDown)
      },
      rule && { label: '检查规则匹配', icon: ScanSearch, run: () => emit('check', rule) },
      { label: '规则文本用法', icon: CircleHelp, run: () => emit('help') }
    ]
  )
}

/** 对表单和导入产生的变化只替换有差异的片段，避免每次同步都跳到首行。 */
const patch = (doc: Text, next: string) => {
  const prev = doc.toString()
  if (prev === next) return
  let from = 0
  let tail = 0
  const size = Math.min(prev.length, next.length)
  while (from < size && prev[from] === next[from]) from++
  while (tail < size - from && prev[prev.length - tail - 1] === next[next.length - tail - 1]) tail++
  return { from, to: prev.length - tail, insert: next.slice(from, next.length - tail) }
}

watch(
  () => props.text,
  (value) => {
    if (!editor) return
    const changes = patch(editor.state.doc, value)
    if (changes) editor.dispatch({ changes, annotations: [fromSnapshot.of(true), isolateHistory.of('full')] })
  }
)

watch([rulesByLine, () => props.errorLine, () => props.previews, () => props.issues], () =>
  editor?.dispatch({ effects: refresh.of() })
)

onMounted(() => {
  editor = new EditorView({
    parent: container.value,
    state: EditorState.create({
      doc: props.text,
      extensions: [
        lineNumbers(),
        history(),
        decorations,
        placeholder('api.example.com 127.0.0.1:8080\n# 编辑完成后按 Ctrl+S 或点击「保存」生效'),
        EditorView.contentAttributes.of({
          'aria-label': '规则文本',
          'aria-multiline': 'true',
          spellcheck: 'false',
          autocorrect: 'off',
          autocapitalize: 'off'
        }),
        keymap.of([
          { key: 'Mod-/', run: toggleSelection },
          {
            key: 'Mod-s',
            run: () => {
              emit('save')
              return true
            }
          },
          ...historyKeymap,
          ...defaultKeymap
        ]),
        EditorView.domEventHandlers({
          compositionstart: () => emit('composing', true),
          compositionend: () => emit('composing', false)
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !update.transactions.some((tr) => tr.annotation(fromSnapshot))) {
            emit(
              'change',
              update.state.doc.toString(),
              update.transactions.some((tr) => tr.annotation(fromList))
            )
          }
          if (update.selectionSet || update.focusChanged || update.docChanged) {
            const { doc, selection } = update.state
            emit('focusLine', update.view.hasFocus ? doc.lineAt(selection.main.head).number : null)
          }
        })
      ]
    })
  })
})
onBeforeUnmount(() => editor?.destroy())

const reveal = (number: number) => {
  if (!editor || number < 1 || number > editor.state.doc.lines) return
  const { from } = editor.state.doc.line(number)
  editor.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'center' }) })
  editor.focus()
}

const toggle = (number: number, disabled: boolean, end = number) => {
  if (!editor || number > editor.state.doc.lines) return
  const lines = Array.from({ length: end - number + 1 }, (_, index) => number + index)
  changeLines(editor, lines, disabled, true)
}

const commentCurrent = () => {
  if (!editor) return
  editor.focus()
  toggleSelection(editor)
}

defineExpose({ reveal, toggle, commentCurrent })
</script>
<style lang="less" scoped>
.view--rule-editor {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--paper);

  &.is-invalid {
    box-shadow: inset 0 0 0 1px var(--danger);
  }

  :deep(.cm-editor) {
    height: 100%;
    font: 13px/24px var(--mono);
    color: var(--ink);
    background: var(--paper);

    &.cm-focused {
      outline: none;
    }

    .cm-scroller {
      height: 100%;
      overflow: auto;
      overscroll-behavior: contain;
      padding: 10px 0 16px;
      font: inherit;
    }

    .cm-content {
      min-height: 100%;
      padding: 0;
      caret-color: var(--accent);
      tab-size: 4;
    }

    .cm-gutters {
      border-right: var(--hairline);
      background: var(--paper);
      color: var(--subtle);
      user-select: none;
    }

    .cm-lineNumbers .cm-gutterElement {
      min-width: 44px;
      padding: 0 12px 0 10px;
      font-size: 12px;
    }

    .cm-line {
      padding: 0 16px 0 10px;
    }

    .cm-placeholder {
      color: var(--subtle);
    }

    .rule-colors();

    .cm-line.has-warning {
      box-shadow: inset 2px 0 var(--warning);
    }

    .cm-content .is-error {
      background: var(--alert);
      box-shadow: inset 2px 0 var(--danger);
    }
  }
}
</style>
