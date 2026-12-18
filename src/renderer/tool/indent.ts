/** 规则编辑器和多行输入共用缩进逻辑，保留选区、换行及原有的制表符。 */
import { isolateHistory } from '@codemirror/commands'
import { ChangeSet, EditorSelection, Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

const unit = '    '
const indentChanges = (doc: Text, from: number, to: number, back: boolean) => {
  const first = doc.lineAt(from)
  if (from === to) {
    if (!back) return ChangeSet.of({ from, insert: unit }, doc.length)
    const before = doc.sliceString(Math.max(first.from, from - unit.length), from)
    const remove = before.match(/(?:\t| +)$/)?.[0]
    if (remove) return ChangeSet.of({ from: from - remove.length, to }, doc.length)
  }

  // 选区恰好停在下一行行首时，保留该行原有的缩进。
  const last = doc.lineAt(Math.max(from, to - 1)).number
  const changes = []
  for (let n = first.number; n <= last; n++) {
    const line = doc.line(n)
    const count = back ? (line.text.slice(0, unit.length).match(/^(?:\t| +)/)?.[0].length ?? 0) : 0
    if (!back || count) changes.push({ from: line.from, to: line.from + count, insert: back ? '' : unit })
  }
  return ChangeSet.of(changes, doc.length)
}

const indent = (target: EventTarget | null, back: boolean) => {
  if (!(target instanceof HTMLElement)) return
  const editor = EditorView.findFromDOM(target)
  if (editor && !editor.state.readOnly && !editor.composing) {
    const { doc, selection } = editor.state
    const { from, to } = selection.main
    const changes = indentChanges(doc, from, to, back)
    if (!changes.empty)
      editor.dispatch({
        changes,
        selection: selection.map(changes, 1),
        annotations: isolateHistory.of('full'),
        userEvent: back ? 'delete.dedent' : 'input.indent',
        scrollIntoView: true
      })
    return
  }

  if (!(target instanceof HTMLTextAreaElement) || target.readOnly || target.disabled) return
  const doc = Text.of(target.value.split('\n'))
  const range = EditorSelection.range(target.selectionStart, target.selectionEnd)
  const changes = indentChanges(doc, range.from, range.to, back)
  if (changes.empty) return
  const next = range.map(changes, 1)
  const direction = target.selectionDirection
  // start 已计入前面各行的变更长度。
  changes.iterChanges((from, to, start, _end, inserted) => {
    target.setRangeText(inserted.toString(), start, start + to - from)
  })
  target.setSelectionRange(next.from, next.to, direction)
  target.dispatchEvent(new InputEvent('input', { bubbles: true }))
}

export { indent }
