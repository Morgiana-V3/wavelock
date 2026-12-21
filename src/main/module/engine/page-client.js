/** 本地调试页的日志及布局回传，只有桌面打开检查窗口时才连接 Weinre。 */
function startPage(script) {
  if (typeof window === 'undefined' || !script) return
  const active = Symbol.for('wavelock.page')
  if (window[active]) return
  window[active] = true
  const endpoint = location.origin + script.dataset.endpoint
  const logs = script.dataset.log === '1'
  const inspect = script.dataset.inspect === '1'
  const queue = []
  const describe = (item) => {
    if (item instanceof Error) return item.message
    if (item && typeof item === 'object') {
      const seen = new WeakSet()
      let budget = 50
      const copy = (value, depth) => {
        if (value === null || typeof value !== 'object')
          return String(value).length > 200
            ? String(value).slice(0, 200)
            : typeof value === 'bigint'
              ? value.toString()
              : value
        if (seen.has(value)) return '[Circular]'
        if (!depth || !budget) return '[…]'
        seen.add(value)
        const result = Array.isArray(value) ? [] : Object.create(null)
        for (const key of Object.keys(value)) {
          if (budget <= 0) break
          budget--
          const entry = Object.getOwnPropertyDescriptor(value, key)
          if (!entry || !('value' in entry)) continue
          result[key] = /password|token|cookie|authorization|secret|session/i.test(key)
            ? '***'
            : copy(entry.value, depth - 1)
        }
        return result
      }
      try {
        return JSON.stringify(copy(item, 4))
      } catch {
        return '[Object]'
      }
    }
    return String(item).slice(0, 800)
  }
  const report = (level, args) => {
    if (queue.length >= 30) return
    try {
      queue.push({ level, text: args.slice(0, 10).map(describe).join(' ').slice(0, 1000) })
    } catch {
      /* 不影响页面控制台 */
    }
  }
  if (logs) {
    for (const name of ['log', 'info', 'warn', 'error', 'debug']) {
      const original = console[name]
      console[name] = function (...args) {
        report(name, args)
        return original.apply(console, args)
      }
    }
    window.addEventListener('error', (event) => report('error', [event.message]))
    window.addEventListener('unhandledrejection', (event) => report('error', [event.reason]))
  }
  let marker
  const mark = (element) => {
    marker?.remove()
    if (!element || !document.body) return
    const box = element.getBoundingClientRect()
    marker = document.createElement('div')
    marker.style.cssText =
      'position:fixed;pointer-events:none;z-index:2147483647;outline:2px solid #2380e8;background:#2380e822'
    Object.assign(marker.style, {
      left: box.left + 'px',
      top: box.top + 'px',
      width: box.width + 'px',
      height: box.height + 'px'
    })
    document.body.appendChild(marker)
  }
  let stopped = false
  let connected = ''
  const tick = async () => {
    if (stopped) return
    try {
      if (!inspect && !queue.length) return
      const elements = []
      const nodes = []
      if (inspect && document.body) {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT)
        do {
          const el = walker.currentNode
          if (el === marker || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName)) continue
          elements.push(el)
          const rect = el.getBoundingClientRect(),
            css = getComputedStyle(el)
          let depth = 0
          for (
            let p = el.parentElement;
            p && p !== document.documentElement && depth < 24;
            p = p.parentElement
          )
            depth++
          nodes.push({
            tag: el.localName.slice(0, 40),
            depth,
            box: Math.round(rect.width) + ' × ' + Math.round(rect.height),
            css: [css.display, css.position, css.fontSize, css.color].join(' · ').slice(0, 120)
          })
        } while (elements.length < 300 && walker.nextNode())
      }
      const res = await fetch(endpoint, {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodes, entries: queue.splice(0) })
      })
      if (!res.ok) {
        stopped = true
        mark()
        return
      }
      const state = await res.json()
      if (inspect && state.inspector && connected !== state.inspector) {
        connected = state.inspector
        window.WeinreServerURL = endpoint + '/'
        window.WeinreServerId = state.inspector
        const target = document.createElement('script')
        target.src = endpoint + '/target/target-script-min.js#' + state.inspector
        document.head.appendChild(target)
      }
      if (!state.inspector) connected = ''
      if (inspect) mark(elements[state.highlight])
    } catch {
      stopped = true
      mark()
    } finally {
      if (!stopped) setTimeout(tick, inspect ? 1100 : 500)
    }
  }
  window.addEventListener(
    'pagehide',
    () => {
      stopped = true
      mark()
    },
    { once: true }
  )
  setTimeout(tick, 100)
}
