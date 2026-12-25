/** 页面内执行的辅助函数。以字符串形式注入，只读取或操作调用方指定的元素。 */

/** 按可见文字查找最合适的元素：优先可交互元素与完全匹配，其次最内层包含该文字的元素。 */
const findByText = `(want, exact) => {
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase()
  const target = norm(want)
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0
  }
  const label = (el) => norm(el.innerText || el.getAttribute('aria-label') || el.value || el.getAttribute('placeholder') || el.title || el.alt)
  const hit = (text) => exact ? text === target : text.includes(target)
  const controls = 'button,a,[role],input,textarea,select,label,summary,option,[onclick],[tabindex],[contenteditable=""],[contenteditable="true"]'
  let best = null
  for (const el of document.querySelectorAll(controls)) {
    const text = label(el)
    if (!hit(text) || !visible(el)) continue
    const score = (text === target ? 0 : 1) * 1e6 + text.length
    if (!best || score < best.score) best = { el, score }
  }
  if (best) return best.el
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT)
  let node, found = null
  while ((node = walker.nextNode())) {
    const el = node.parentElement
    if (!el || !visible(el)) continue
    const text = norm(el.innerText)
    if (!hit(text)) continue
    if (!found || text.length < norm(found.innerText).length) found = el
  }
  return found
}`

const describeElement = `function () {
  const el = this
  const name = el.tagName ? el.tagName.toLowerCase() : 'node'
  const id = el.id ? '#' + el.id : ''
  const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).slice(0, 3).join('.') : ''
  const text = String(el.innerText || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 60)
  return name + id + cls + (text ? ' "' + text + '"' : '')
}`

/** 检查点击坐标处是否是目标本身或其子元素，遮罩、弹窗盖住时返回遮挡元素的描述。 */
const hitTest = `function (x, y) {
  if (this.getRootNode() !== document) return null
  const top = document.elementFromPoint(x, y)
  if (!top || top === this || this.contains(top)) return null
  if (top.tagName === 'LABEL' && top.control === this) return null
  const describe = ${describeElement}
  return describe.call(top)
}`

/** 让输入框获得焦点并选中原有内容，后续 insertText 会替换选区，React/Vue 能收到 input 事件。 */
const prepareFill = `function (value) {
  const el = this
  el.scrollIntoView({ block: 'center', inline: 'center' })
  const tag = el.tagName
  if (tag === 'SELECT') {
    const option = [...el.options].find((o) => o.value === value || o.text.trim() === value)
    if (!option) return { kind: 'missing-option' }
    el.value = option.value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return { kind: 'select', value: option.value }
  }
  if (tag === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
    return { kind: 'toggle', checked: el.checked }
  }
  el.focus()
  if (el.isContentEditable) {
    const range = document.createRange()
    range.selectNodeContents(el)
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    return { kind: 'editable' }
  }
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    try { el.select() } catch {}
    return { kind: 'input' }
  }
  return { kind: 'other' }
}`

/** 部分输入类型（日期、数字）不接受 insertText，回退为原生 setter 并派发事件。 */
const forceValue = `function (value) {
  const el = this
  if (el.value === value) return true
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  return el.value === value
}`

export { findByText, describeElement, hitTest, prepareFill, forceValue }
