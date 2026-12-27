/** 普通表单保留浏览器的撤销栈。只有用户选中粘贴后才尝试读取剪贴板。 */
import { ClipboardPaste, Copy, Redo2, Scissors, TextSelect, Undo2 } from 'lucide-vue-next'
import { toast } from '@/renderer/component/Toast'
import { openMenu, copyItem } from './menu'

const pasteText = async (insert: (value: string) => void) => {
  try {
    const text = await navigator.clipboard.readText()
    if (text) insert(text)
    else toast('剪贴板中没有文本')
  } catch {
    toast('无法直接读取剪贴板，请按 Ctrl + V 粘贴')
  }
}
const inputMenu = (event: MouseEvent) => {
  if (event.defaultPrevented) return
  const target = event.target
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
    // 界面文字不能框选，代码、响应和日志在这里整段复制。
    const block = target instanceof Element && target.closest<HTMLElement>('pre, code, [data-copy]')
    const text = block && (block.dataset.copy ?? block.textContent)
    if (text) openMenu(event, '内容', [copyItem('复制内容', text)])
    return
  }
  if (
    target.disabled ||
    target.selectionStart === null ||
    target.selectionEnd === null ||
    target.type === 'password'
  )
    return
  const start = target.selectionStart
  const end = target.selectionEnd
  const value = target.value
  const run = (command: string) => {
    if (target.value !== value) return
    target.focus({ preventScroll: true })
    target.setSelectionRange(start, end)
    return document.execCommand(command)
  }
  const paste = async () => {
    if (run('paste')) return
    await pasteText((text) => {
      if (!target.isConnected || target.value !== value) return
      target.focus({ preventScroll: true })
      target.setSelectionRange(start, end)
      document.execCommand('insertText', false, text)
    })
  }
  const editable = !target.readOnly
  openMenu(
    event,
    '文本编辑',
    [
      editable && {
        label: '撤销',
        icon: Undo2,
        shortcut: 'Ctrl+Z',
        disabled: !document.queryCommandEnabled('undo'),
        run: () => run('undo')
      },
      editable && {
        label: '重做',
        icon: Redo2,
        shortcut: 'Ctrl+Y',
        disabled: !document.queryCommandEnabled('redo'),
        run: () => run('redo')
      }
    ],
    [
      editable && {
        label: '剪切',
        icon: Scissors,
        shortcut: 'Ctrl+X',
        disabled: start === end,
        run: () => run('cut')
      },
      { label: '复制', icon: Copy, shortcut: 'Ctrl+C', disabled: start === end, run: () => run('copy') },
      editable && { label: '粘贴', icon: ClipboardPaste, shortcut: 'Ctrl+V', run: paste }
    ],
    [
      {
        label: '全选',
        icon: TextSelect,
        shortcut: 'Ctrl+A',
        disabled: !value,
        run: () => {
          target.focus()
          target.select()
        }
      }
    ]
  )
}
export { pasteText, inputMenu }
