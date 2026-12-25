/** 把 Enter、Control+A 一类的按键描述转换为 CDP Input 事件参数。 */
import { problem } from '@/main/lib/result'

const named: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { code: 'Tab', keyCode: 9 },
  Escape: { code: 'Escape', keyCode: 27 },
  Backspace: { code: 'Backspace', keyCode: 8 },
  Delete: { code: 'Delete', keyCode: 46 },
  Space: { code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  Home: { code: 'Home', keyCode: 36 },
  End: { code: 'End', keyCode: 35 },
  PageUp: { code: 'PageUp', keyCode: 33 },
  PageDown: { code: 'PageDown', keyCode: 34 },
  F5: { code: 'F5', keyCode: 116 },
  F12: { code: 'F12', keyCode: 123 }
}
const modifiers: Record<string, number> = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Shift: 8 }

const parseKey = (input: string) => {
  const parts = input.split('+').map((item) => item.trim())
  const key = parts.pop() || (input.endsWith('+') ? '+' : '')
  let mask = 0
  for (const part of parts) {
    if (!modifiers[part]) throw problem('INVALID_KEY', '无法识别的修饰键：' + part.slice(0, 20))
    mask |= modifiers[part]
  }
  const known = named[key]
  let event: { key: string; code: string; windowsVirtualKeyCode: number; text?: string }
  if (known)
    event = {
      key: key === 'Space' ? ' ' : key,
      code: known.code,
      windowsVirtualKeyCode: known.keyCode,
      text: known.text
    }
  else if ([...key].length === 1) {
    const upper = key.toUpperCase()
    const code = /[A-Z]/.test(upper) ? 'Key' + upper : /\d/.test(key) ? 'Digit' + key : ''
    event = { key, code, windowsVirtualKeyCode: upper.charCodeAt(0), text: key }
  } else throw problem('INVALID_KEY', '无法识别的按键：' + key.slice(0, 20))
  // 组合键不产生字符输入，避免 Control+A 在输入框里写入字母。
  if (mask & ~8) delete event.text
  return { ...event, modifiers: mask }
}

export { parseKey }
