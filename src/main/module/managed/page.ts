/** 页面内执行的辅助函数。以字符串形式注入，支持穿透开放 Shadow DOM 与同源 iframe。 */

/** 递归收集当前文档、开放 Shadow DOM 及同源 iframe 内的所有根节点。 */
const collectRoots = `const collectRoots = (root, out = []) => {
  if (!root || out.includes(root)) return out
  out.push(root)
  const walker = (root.ownerDocument || root).createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
  let node
  while ((node = walker.nextNode())) {
    if (node.shadowRoot) collectRoots(node.shadowRoot, out)
    if (node.tagName === 'IFRAME') {
      try {
        if (node.contentDocument) collectRoots(node.contentDocument, out)
      } catch {}
    }
  }
  return out
}`

/** 穿透开放 Shadow DOM 与同源 iframe 按 CSS 选择器查找元素。 */
const queryDeep = `(selector) => {
  ${collectRoots}
  for (const root of collectRoots(document)) {
    try {
      const hit = root.querySelector(selector)
      if (hit) return hit
    } catch {}
  }
  return null
}`

/** 穿透开放 Shadow DOM 与同源 iframe 按可见文字查找最合适的元素。 */
const findByText = `(want, exact) => {
  ${collectRoots}
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase()
  const target = norm(want)
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) return false
    const s = (el.ownerDocument.defaultView || window).getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0
  }
  const label = (el) => norm(el.innerText || el.getAttribute('aria-label') || el.value || el.getAttribute('placeholder') || el.title || el.alt)
  const hit = (text) => exact ? text === target : text.includes(target)
  const controls = 'button,a,[role],input,textarea,select,label,summary,option,[onclick],[tabindex],[contenteditable=""],[contenteditable="true"]'
  const roots = collectRoots(document)
  let best = null
  for (const root of roots) {
    for (const el of root.querySelectorAll(controls)) {
      const text = label(el)
      if (!hit(text) || !visible(el)) continue
      const score = (text === target ? 0 : 1) * 1e6 + text.length
      if (!best || score < best.score) best = { el, score }
    }
  }
  if (best) return best.el
  let found = null
  for (const root of roots) {
    const doc = root.ownerDocument || root
    const walker = doc.createTreeWalker(root === doc ? (doc.body || doc.documentElement) : root, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      const el = node.parentElement
      if (!el || !visible(el)) continue
      const text = norm(el.innerText)
      if (!hit(text)) continue
      if (!found || text.length < norm(found.innerText).length) found = el
    }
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

/** 检查点击坐标处是否是目标本身或其子元素，兼容开放 Shadow DOM 和同源 iframe。 */
const hitTest = `function (x, y) {
  const doc = this.ownerDocument
  let lx = x
  let ly = y
  let win = doc.defaultView
  while (win && win !== window) {
    const frame = win.frameElement
    if (!frame) break
    const rect = frame.getBoundingClientRect()
    lx -= rect.left
    ly -= rect.top
    win = frame.ownerDocument.defaultView
  }
  const deepPoint = (root, px, py) => {
    let top = root.elementFromPoint ? root.elementFromPoint(px, py) : null
    while (top && top.shadowRoot && top.shadowRoot.elementFromPoint) {
      const inner = top.shadowRoot.elementFromPoint(px, py)
      if (!inner || inner === top) break
      top = inner
    }
    return top
  }
  const top = deepPoint(doc, lx, ly)
  if (!top || top === this || this.contains(top)) return null
  if (top.tagName === 'LABEL' && top.control === this) return null
  const root = this.getRootNode()
  if (root instanceof ShadowRoot && (top === root.host || root.contains(top))) return null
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
    const range = el.ownerDocument.createRange()
    range.selectNodeContents(el)
    const selection = (el.ownerDocument.defaultView || window).getSelection()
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
  const view = el.ownerDocument.defaultView || window
  const proto = el.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  return el.value === value
}`

/** 从触发按钮、label 或上传容器中找到实际关联的 input[type=file]。 */
const resolveFileInput = `function () {
  const el = this
  if (el.tagName === 'INPUT' && el.type === 'file') return el
  if (el.tagName === 'LABEL' && el.control && el.control.tagName === 'INPUT' && el.control.type === 'file') return el.control
  const inside = el.querySelector && el.querySelector('input[type="file"]')
  if (inside) return inside
  if (el.shadowRoot) {
    const inShadow = el.shadowRoot.querySelector('input[type="file"]')
    if (inShadow) return inShadow
  }
  const parent = el.parentElement
  if (parent) {
    const inputs = parent.querySelectorAll('input[type="file"]')
    if (inputs.length === 1) return inputs[0]
  }
  return null
}`

/** 滚动指定容器或文档视口，返回滚动后的位置与最大可滚动范围。 */
const scrollElement = `function (dx, dy, position) {
  const el = this
  const doc = el.ownerDocument || document
  const isDoc = el === doc.documentElement || el === doc.body || el === doc.scrollingElement
  const box = isDoc ? (doc.scrollingElement || doc.documentElement) : el
  if (position === 'intoView' && !isDoc) {
    el.scrollIntoView({ block: 'center', inline: 'center' })
  } else if (position === 'top') {
    box.scrollTop = 0
    box.scrollLeft = 0
  } else if (position === 'bottom') {
    box.scrollTop = box.scrollHeight
  } else {
    box.scrollBy({ left: dx || 0, top: dy || 0 })
  }
  return {
    scrollX: Math.round(box.scrollLeft),
    scrollY: Math.round(box.scrollTop),
    maxScrollX: Math.max(0, Math.round(box.scrollWidth - box.clientWidth)),
    maxScrollY: Math.max(0, Math.round(box.scrollHeight - box.clientHeight))
  }
}`

export {
  queryDeep,
  findByText,
  describeElement,
  hitTest,
  prepareFill,
  forceValue,
  resolveFileInput,
  scrollElement
}
