/** 网页日志及布局回传，只有桌面打开检查窗口时才连接 Weinre。 */
function startPage(script) {
  if (typeof window === 'undefined' || !script || !window.fetch) return
  const data = script.dataset
  // 网页的框架会核对自己的标签，用完就移除。
  if (script.remove) script.remove()
  const active = Symbol.for('wavelock.page')
  // 调试浏览器自带开发者工具，自动抓取会让其中的日志行号失真。
  if (window[active] || (data.auto === '1' && window[Symbol.for('wavelock.managed')])) return
  /** 每条日志的时间和真实位置。手机调试接入前的日志，浏览器只记得是这个脚本打印的，靠它找回位置。 */
  const places = []
  window[active] = { places }
  const endpoint = location.origin + data.endpoint
  const logs = data.log === '1'
  const inspect = data.inspect === '1'
  // 网页之后可能替换这些方法，提前留下原始版本，避免自己的请求又被网页记录。
  const post = window.fetch.bind(window)
  const setTimer = window.setTimeout.bind(window)
  const clearTimer = window.clearTimeout.bind(window)
  const queue = []
  let dropped = 0
  let isReporting = false
  let stopped = false

  // 只保留文件路径和行列号，查询参数可能含凭据。
  const hideQuery = (text) => text.replace(/[?#][^\s():]*(?=:\d+:\d+)/g, '')
  /** 从调用栈找出打印日志的位置，前两层是这里自己的函数。 */
  const locate = () => {
    const lines = String(new Error().stack || '')
      .split('\n')
      .filter((line) => /:\d+:\d+\)?$/.test(line))
    const place = /((?:https?|file|blob|webpack[\w-]*):[^\s()]+:\d+:\d+)\)?$/.exec(lines[2] || '')
    return place ? hideQuery(place[1]).slice(0, 500) : undefined
  }

  const clip = (text, max) => (text.length > max ? text.slice(0, max) + '…' : text)
  const nameOf = (value) => {
    try {
      const proto = Object.getPrototypeOf(value)
      return proto ? String((proto.constructor && proto.constructor.name) || '') : ''
    } catch {
      return ''
    }
  }
  /** 折叠时显示的一小段内容，不再展开更深的对象。 */
  const brief = (part) => (part.items ? part.brief || part.text : clip(part.text, 60))
  const describe = (value, depth, state) => {
    const kind = typeof value
    if (value === null || value === undefined) return { kind: 'empty', text: String(value) }
    if (kind === 'string') return { kind, text: JSON.stringify(clip(value, 300)) }
    if (kind === 'bigint') return { kind: 'number', text: clip(String(value), 300) + 'n' }
    if (kind === 'number' || kind === 'boolean') return { kind: 'number', text: String(value) }
    if (kind === 'symbol') return { kind: 'string', text: clip(String(value), 300) }
    if (kind === 'function') return { kind, text: 'ƒ ' + clip(String(value.name || ''), 80) + '()' }
    if (value instanceof Error) {
      const title = String(value)
      const stack = String(value.stack || '')
      const text = stack.includes(String(value.message)) ? stack : title + (stack ? '\n' + stack : '')
      return { kind: 'object', text: clip(hideQuery(text.split('\n').slice(0, 12).join('\n')), 1500) }
    }
    if (value instanceof Date || value instanceof RegExp) return { kind: 'object', text: String(value) }
    if (value.nodeType === 1 && value.localName)
      return {
        kind: 'object',
        text: clip('<' + value.localName + (value.id ? '#' + value.id : '') + '>', 120)
      }
    const name = nameOf(value)
    const isList = Array.isArray(value)
    const size = isList || value instanceof Map || value instanceof Set ? value.length || value.size || 0 : 0
    const short =
      isList || size ? (name || 'Array') + '(' + size + ')' : name && name !== 'Object' ? name : '{…}'
    if (state.seen.includes(value)) return { kind: 'empty', text: '[循环引用]' }
    if (!depth || state.budget <= 0) return { kind: 'object', text: short }
    state.seen.push(value)
    const items = []
    let hidden = 0
    const add = (key, read) => {
      if (state.budget <= 0) return hidden++
      state.budget--
      let item
      try {
        item = read()
      } catch {
        item = { kind: 'empty', text: '[无法读取]' }
      }
      items.push({ name: clip(String(key), 120), value: item })
    }
    if (value instanceof Map || value instanceof Set) {
      let index = 0
      for (const item of value) {
        const pair = value instanceof Map ? { key: item[0], value: item[1] } : item
        add(index++, () => describe(pair, depth - 1, state))
        if (hidden) break
      }
      hidden = size - items.length
    } else {
      const keys = Object.keys(value)
      for (const key of keys) {
        add(key, () => {
          const entry = Object.getOwnPropertyDescriptor(value, key)
          // 取值函数可能有副作用，不主动执行。
          if (entry && !('value' in entry)) return { kind: 'empty', text: '(...)' }
          return describe(value[key], depth - 1, state)
        })
        if (hidden) break
      }
      hidden = keys.length - items.length
    }
    state.seen.pop()
    const shown = items
      .slice(0, isList ? 8 : 5)
      .map((item) => (isList ? '' : item.name + ': ') + brief(item.value))
    if (items.length > shown.length || hidden) shown.push('…')
    const title = isList ? '(' + size + ') ' : name && name !== 'Object' ? short + ' ' : ''
    const text = title + (isList ? '[' + shown.join(', ') + ']' : '{' + shown.join(', ') + '}')
    if (hidden) items.push({ name: '…', value: { kind: 'empty', text: '还有 ' + hidden + ' 项没有记录' } })
    return { kind: 'object', text: clip(text, 400), brief: short, isList, items }
  }
  /** 搜索和 Agent 使用的完整文字。 */
  const flatten = (part) => {
    if (!part.items) return part.text
    const inner = part.items.map(
      (item) => (part.isList ? '' : JSON.stringify(item.name) + ':') + flatten(item.value)
    )
    return (part.isList ? '[' : '{') + inner.join(',') + (part.isList ? ']' : '}')
  }
  /** 处理 %s、%d 和 %c 等占位符，样式不保留。 */
  const format = (args) => {
    const first = args[0]
    if (typeof first !== 'string' || args.length < 2 || !/%[sdifoOc%]/.test(first)) return args
    let index = 1
    const text = first.replace(/%([sdifoOc%])/g, (all, kind) => {
      if (kind === '%') return '%'
      if (index >= args.length) return all
      const value = args[index++]
      if (kind === 'c') return ''
      if (kind === 'd' || kind === 'i') return String(Math.trunc(Number(value)))
      if (kind === 'f') return String(Number(value))
      return typeof value === 'string' ? value : describe(value, 1, { budget: 20, seen: [] }).text
    })
    return [text].concat(args.slice(index))
  }
  const report = (level, input, source) => {
    // 读取对象时可能触发网页自己的代码，其中的日志不再记录。
    if (stopped || isReporting) return
    if (queue.length >= 300) {
      dropped++
      return
    }
    isReporting = true
    try {
      const state = { budget: 200, seen: [] }
      const parts = format(input.slice(0, 20)).map((item) =>
        typeof item === 'string' ? { kind: 'string', text: clip(item, 2000) } : describe(item, 6, state)
      )
      queue.push(
        JSON.stringify({
          level,
          text: clip(parts.map(flatten).join(' '), 2000),
          parts: parts.some((part) => part.items) ? parts : undefined,
          source
        })
      )
    } catch {
      /* 不影响页面控制台 */
    }
    isReporting = false
  }

  const remember = (source) => {
    places.push([Date.now(), source || ''])
    if (places.length > 1000) places.shift()
  }

  if (logs) {
    const levels = { log: 'log', info: 'info', warn: 'warn', error: 'error', debug: 'debug' }
    for (const name of ['dir', 'table', 'trace', 'group', 'groupCollapsed']) levels[name] = 'log'
    for (const name of Object.keys(levels)) {
      const original = console[name]
      if (typeof original !== 'function') continue
      console[name] = function (...args) {
        const source = locate()
        report(levels[name], args, source)
        remember(source)
        return original.apply(console, args)
      }
    }
    const assert = console.assert
    console.assert = function (isTrue, ...args) {
      if (!isTrue) {
        const source = locate()
        report('error', ['Assertion failed:'].concat(args), source)
        remember(source)
      }
      return assert.call(console, isTrue, ...args)
    }
    window.addEventListener(
      'error',
      (event) => {
        const target = event.target
        if (target && target !== window) {
          const url = target.currentSrc || target.src || target.href
          if (typeof url === 'string' && url && target.localName)
            report('error', ['资源加载失败 <' + target.localName + '> ' + url.replace(/[?#].*$/, '')])
          return
        }
        const place = event.filename && [event.filename, event.lineno, event.colno].join(':')
        report(
          'error',
          [event.error instanceof Error ? event.error : event.message],
          place && hideQuery(place)
        )
      },
      true
    )
    window.addEventListener('unhandledrejection', (event) => {
      report('error', ['未处理的 Promise 错误', event.reason])
    })
  }

  let marker
  const mark = (element) => {
    if (marker) marker.remove()
    if (!element || !document.body) return
    const box = element.getBoundingClientRect()
    marker = document.createElement('div')
    marker.style.cssText =
      'position:fixed;pointer-events:none;z-index:2147483647;outline:2px solid #2380e8;background:#2380e822'
    marker.style.left = box.left + 'px'
    marker.style.top = box.top + 'px'
    marker.style.width = box.width + 'px'
    marker.style.height = box.height + 'px'
    document.body.appendChild(marker)
  }
  const readNodes = () => {
    const elements = []
    const nodes = []
    if (!inspect || !document.body) return { elements, nodes }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT)
    do {
      const el = walker.currentNode
      if (el === marker || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName)) continue
      elements.push(el)
      const rect = el.getBoundingClientRect()
      const css = getComputedStyle(el)
      let depth = 0
      for (let p = el.parentElement; p && p !== document.documentElement && depth < 24; p = p.parentElement)
        depth++
      nodes.push({
        tag: el.localName.slice(0, 40),
        depth,
        box: Math.round(rect.width) + ' × ' + Math.round(rect.height),
        css: [css.display, css.position, css.fontSize, css.color].join(' · ').slice(0, 120)
      })
    } while (elements.length < 300 && walker.nextNode())
    return { elements, nodes }
  }

  const take = (max) => {
    const batch = []
    let size = 0
    while (queue.length && batch.length < 50 && (!batch.length || size + queue[0].length < max)) {
      size += queue[0].length
      batch.push(queue.shift())
    }
    return batch
  }
  const send = (batch, nodes, isClosing) => {
    const entries = batch.slice()
    if (dropped) {
      const text = '日志太多，省略了 ' + dropped + ' 条'
      entries.push(JSON.stringify({ level: 'warn', text }))
      dropped = 0
    }
    const info = JSON.stringify({
      path: location.pathname.slice(0, 500),
      frame: window.parent !== window,
      closing: !!isClosing,
      nodes
    })
    const body = info.slice(0, -1) + ',"entries":[' + entries.join(',') + ']}'
    return post(endpoint, {
      method: 'POST',
      mode: 'same-origin',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      redirect: 'error',
      // 跳转时尚未发完的日志也能送达，浏览器限制这类请求的大小。
      keepalive: body.length < 16000,
      headers: { 'Content-Type': 'application/json' },
      body
    })
  }

  let connected = ''
  let sentAt = 0
  let failures = 0
  let timer
  /** 同一时间只保留一个计时，网页从后退缓存恢复时不会重复上报。 */
  const later = (wait) => {
    clearTimer(timer)
    timer = setTimer(tick, wait)
  }
  const tick = async () => {
    if (stopped) return
    let wait = inspect ? 1100 : 400
    // 没有新日志时偶尔报告一次，让控制台知道网页还开着。
    if (sentAt && !inspect && !queue.length && Date.now() - sentAt < 20000) {
      later(wait)
      return
    }
    const batch = take(200000)
    try {
      const { elements, nodes } = readNodes()
      const res = await send(batch, nodes)
      const state = res.ok ? await res.json().catch(() => undefined) : undefined
      if (!state) {
        stopped = true
        mark()
        return
      }
      sentAt = Date.now()
      failures = 0
      if (queue.length) wait = 50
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
      // 断网或代理重启时稍后再试，仍不通就停止。
      queue.unshift(...batch)
      wait = 2000 * ++failures
      if (failures > 5) stopped = true
      mark()
    }
    if (!stopped) later(wait)
  }

  let isHidden = false
  window.addEventListener('pagehide', () => {
    if (stopped) return
    send(take(15000), [], true).catch(() => undefined)
    stopped = true
    isHidden = true
    mark()
  })
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted || !isHidden) return
    isHidden = false
    stopped = false
    sentAt = 0
    later(0)
  })
  later(100)
}
