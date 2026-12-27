// 在网页的独立脚本环境里记录用户操作。网页访问不到这里的变量，只读取事件，不改动页面。
;(() => {
  const world = globalThis
  if (world.wavelockTrace?.document === document) return
  world.wavelockTrace?.stop()
  const controller = new AbortController()
  world.wavelockTrace = { document, stop: () => controller.abort() }

  const fieldTags = ['INPUT', 'TEXTAREA', 'SELECT']
  const secretName = /passw|pwd|passcode|cvv|cvc|card.?num/i
  const secrets = new WeakSet()
  let sequence = 0
  let lastAt = 0
  let lastClick = { at: 0, control: null }

  const clean = (value, max = 80) => {
    const text = String(value ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    return text.length > max ? text.slice(0, max) + '…' : text
  }
  const send = (data) => {
    if (window !== window.top) data.frame = location.href
    try {
      world.__wavelockTrace?.(JSON.stringify(data))
    } catch {
      // 录制已停止时没有接收方。
    }
  }

  const isToggle = (el) => el?.tagName === 'INPUT' && ['checkbox', 'radio'].includes(el.type)
  const isButton = (el) =>
    el.tagName === 'INPUT' && ['button', 'submit', 'reset', 'image', 'file'].includes(el.type)
  const isText = (el) =>
    Boolean(el?.isContentEditable) ||
    el?.tagName === 'TEXTAREA' ||
    (el?.tagName === 'INPUT' && !isToggle(el) && !isButton(el))
  /** 切换成明文显示的密码框仍按密码处理。 */
  const isSecret = (el) => {
    if (secrets.has(el)) return true
    const found =
      el.type === 'password' ||
      /password|one-time-code|cc-/.test(el.getAttribute?.('autocomplete') ?? '') ||
      secretName.test((el.name ?? '') + ' ' + (el.id ?? ''))
    if (found) secrets.add(el)
    return found
  }

  /** 标签里的文字，不含其中控件自己的内容。 */
  const getText = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
      [...fieldTags, 'SCRIPT', 'STYLE'].includes(node.tagName)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT
    )
    let text = ''
    while (text.length < 200 && walker.nextNode())
      if (walker.currentNode.nodeType === 3) text += ' ' + walker.currentNode.data
    return clean(text)
  }
  /** 占位文字可能是轮换的热词，单独记录，不当作名称。 */
  const getPlaceholder = (el) =>
    clean(
      el.getAttribute('placeholder') ||
        el.getAttribute('aria-placeholder') ||
        el.getAttribute('data-placeholder') ||
        ''
    )
  const getName = (el) => {
    const root = el.getRootNode()
    const labelled = el.getAttribute('aria-labelledby')
    const names = [
      () =>
        labelled &&
        clean(
          labelled
            .split(/\s+/)
            .map((id) => root.getElementById?.(id)?.textContent)
            .join(' ')
        ),
      () => el.getAttribute('aria-label'),
      () => el.labels?.[0] && getText(el.labels[0]),
      () => isButton(el) && el.value,
      () => el.getAttribute('alt') || el.querySelector?.('img[alt]')?.alt,
      () => !fieldTags.includes(el.tagName) && !el.isContentEditable && getText(el),
      () => el.getAttribute('title'),
      () => !getPlaceholder(el) && el.getAttribute('name')
    ]
    for (const read of names) {
      const name = clean(read() || '')
      if (name) return name
    }
  }
  const getRole = (el) => {
    const role = el.getAttribute('role')
    if (role) return role
    const tag = el.tagName.toLowerCase()
    if (tag === 'a') return 'link'
    if (tag === 'select') return 'combobox'
    if (tag === 'input') return isToggle(el) ? el.type : isButton(el) ? 'button' : 'textbox'
    if (tag === 'textarea' || el.isContentEditable) return 'textbox'
    return tag
  }
  const getSelector = (el) => {
    const root = el.getRootNode()
    const isUnique = (selector) => {
      try {
        return root.querySelectorAll(selector).length === 1
      } catch {
        return false
      }
    }
    const tag = el.tagName.toLowerCase()
    const direct = (node) => {
      const id = node.id
      // 含长数字或冒号的编号多半是自动生成的，刷新后会变。
      if (id && !/\d{4}|:/.test(id) && isUnique('#' + CSS.escape(id))) return '#' + CSS.escape(id)
      for (const name of ['data-testid', 'data-test', 'data-qa', 'name']) {
        const value = node.getAttribute(name)
        const selector = node.tagName.toLowerCase() + '[' + name + '=' + JSON.stringify(value) + ']'
        if (value && isUnique(selector)) return selector
      }
    }
    const own = direct(el)
    if (own) return own
    let path = ''
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const base = node === el ? undefined : direct(node)
      if (base) return base + ' > ' + path
      const same = [...(node.parentElement?.children ?? [])].filter((item) => item.tagName === node.tagName)
      const step =
        node.tagName.toLowerCase() + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(node) + 1) + ')' : '')
      path = path ? step + ' > ' + path : step
      if (isUnique(path)) return path
    }
    return path || tag
  }
  /** 图标按钮常常没有文字，类名和图标名往往写明了用途，例如 close-btn。 */
  const getHint = (el) => {
    const words = new Set()
    for (const node of [el, ...[...el.querySelectorAll('svg,use,i')].slice(0, 3), el.parentElement]) {
      if (!node) continue
      const icon = (node.getAttribute('href') ?? node.getAttribute('xlink:href') ?? '').match(/^#(.+)/)?.[1]
      for (const item of [...(node.getAttribute('class') ?? '').split(/\s+/), icon ?? '']) {
        // 去掉构建工具加的随机后缀，纯随机的类名没有意义。
        const word = item.replace(/[_-]+(?=[a-z]*\d)[a-z\d]+$/i, '')
        if (/^[a-z][a-z_-]{2,}$/i.test(word) && words.size < 4) words.add(word)
      }
    }
    return clean([...words].join(' ')) || undefined
  }
  const getNear = (el) => {
    let node = el.parentElement
    for (let i = 0; i < 5 && node && node !== document.body; i++, node = node.parentElement) {
      const text = clean(getText(node), 40)
      if (text) return text
    }
  }
  const describe = (el) => {
    const name = getName(el)
    const placeholder = name ? undefined : getPlaceholder(el) || undefined
    const isBare = !name && !placeholder
    return {
      role: getRole(el),
      name,
      placeholder,
      hint: isBare ? getHint(el) : undefined,
      near: isBare ? getNear(el) : undefined,
      selector: getSelector(el)
    }
  }

  const controls =
    'button,a,input,select,textarea,summary,label,option,[role],[onclick],[contenteditable=""],[contenteditable="true"]'
  const pick = (event) => {
    const path = event.composedPath().filter((node) => node.nodeType === 1)
    const control = path.slice(0, 8).find((node) => node.matches(controls))
    if (control || !path[0]) return control
    // 点在小图标里时取外面的元素，图形本身的路径没有意义。大图形可能是图表，保留点中的部分。
    const icon = path[0].closest('svg')
    return icon?.parentElement && icon.getBoundingClientRect().width <= 48 ? icon.parentElement : path[0]
  }
  const listen = (type, handler, isTrustedOnly = true) =>
    window.addEventListener(
      type,
      (event) => {
        if (isTrustedOnly && !event.isTrusted) return
        try {
          handler(event)
        } catch {
          // 特殊元素描述失败时只丢掉这一步，不影响网页。
        }
      },
      { capture: true, passive: true, signal: controller.signal }
    )
  /** 一次性操作。会结束还在合并的输入和滚动。 */
  const emit = (data) => {
    flush()
    typing = undefined
    scrolling = undefined
    lastAt = performance.now()
    send(data)
  }

  // 连续输入和滚动在开始时就上报，之后用同一个 key 更新，顺序不会排到它引发的请求后面。
  let typing
  let scrolling
  const update = (item) => {
    clearTimeout(item.timer)
    item.timer = undefined
    item.sentAt = performance.now()
    send(item.read())
  }
  const push = (item) => {
    lastAt = performance.now()
    if (item.sentAt === undefined || lastAt - item.sentAt > 300) return update(item)
    item.timer ??= setTimeout(() => update(item), 300)
  }
  const flush = () => {
    for (const item of [typing, scrolling]) if (item?.timer) update(item)
  }

  const readValue = (el) => {
    if (isSecret(el)) return { value: null, masked: true }
    if (el.tagName === 'SELECT')
      return { value: clean([...el.selectedOptions].map((item) => item.text).join('、'), 500) }
    if (el.type === 'file') return { value: clean([...el.files].map((item) => item.name).join('、'), 500) }
    return { value: String(el.isContentEditable ? el.innerText : (el.value ?? '')).slice(0, 5000) }
  }
  const onInput = (event) => {
    const el = event.composedPath()[0]
    if (!el || isToggle(el) || (!isText(el) && el.tagName !== 'SELECT' && el.type !== 'file')) return
    if (typing?.el !== el) {
      flush()
      scrolling = undefined
      const key = ++sequence
      const target = describe(el)
      typing = { el, read: () => ({ type: 'input', key, target, ...readValue(el) }) }
    }
    push(typing)
  }
  listen('focusin', (event) => {
    const el = event.composedPath()[0]
    if (el?.tagName === 'INPUT') isSecret(el)
  })
  listen('input', onInput)
  listen('change', (event) => event.composedPath()[0]?.type === 'file' && onInput(event))
  listen('pagehide', flush)
  listen('blur', flush)

  let gestureAt = -Infinity
  let press
  const onClick = (event, button) => {
    const target = pick(event)
    if (!target) return
    const now = performance.now()
    // 点标签会再触发一次控件的点击，复选框留控件那次，其他控件留标签那次。
    const label = target.closest('label')
    const isLabel = label && label.control && target !== label.control && !button
    if (isLabel && isToggle(label.control)) return
    if (lastClick.control === target && now - lastClick.at < 80) return
    // 回车提交会附带一次按钮点击。
    if (!event.detail && !isToggle(target) && now - lastAt < 50) return
    if (press?.isDragged && now - press.endedAt < 50) return
    lastClick = { at: now, control: isLabel ? label.control : null }
    gestureAt = -Infinity
    emit({
      type: 'click',
      target: describe(target),
      x: Math.round(event.clientX),
      y: Math.round(event.clientY),
      button,
      checked: isToggle(target) ? target.checked : undefined
    })
  }
  listen('click', (event) => onClick(event))
  listen('auxclick', (event) => event.button === 1 && onClick(event, 'middle'))
  listen('contextmenu', (event) => event.button === 2 && onClick(event, 'right'))

  listen('keydown', (event) => {
    const { key } = event
    if (/^(?:Arrow|Page|Home|End| )/.test(key)) gestureAt = performance.now()
    if (
      event.repeat ||
      event.isComposing ||
      /^(?:Control|Shift|Alt|Meta|Process|Unidentified|Dead)/.test(key)
    )
      return
    const el = event.composedPath()[0]
    // AltGr 用来输入字符，不是快捷键。
    const hasModifier =
      (event.ctrlKey || event.metaKey || event.altKey) && !event.getModifierState('AltGraph')
    const isEditing = isText(el)
    if (isEditing && !hasModifier) {
      const isLine = el.tagName === 'TEXTAREA' || el.isContentEditable
      if (key !== 'Escape' && (key !== 'Enter' || (isLine && event.shiftKey))) return
    }
    // 封闭的自定义元素里可能是密码框，不记录单个字符。
    if (!isEditing && key.length === 1 && el?.tagName?.includes('-')) return
    // 控件上的空格和回车会触发点击，下拉框的方向键会触发输入，不重复记。
    if (!isEditing && !hasModifier && el?.matches?.('button,a,summary,input,select')) {
      if ([' ', 'Enter', 'Tab'].includes(key) || el.tagName === 'SELECT') return
    }
    if (key === 'Tab') return
    const names = [
      event.ctrlKey && 'Ctrl',
      event.altKey && 'Alt',
      event.metaKey && 'Meta',
      event.shiftKey && key.length > 1 && 'Shift',
      key === ' ' ? 'Space' : key.length === 1 && hasModifier ? key.toUpperCase() : key
    ]
    emit({
      type: 'key',
      key: names.filter(Boolean).join('+'),
      target: el?.nodeType === 1 && el !== document.body ? describe(el) : undefined
    })
  })

  listen('wheel', () => (gestureAt = performance.now()))
  listen('scroll', (event) => {
    const now = performance.now()
    // 页面自己滚动的不算。惯性滚动没有手势，但事件是连续的。
    const isUser = now - gestureAt < 300 || (press && !press.endedAt)
    if (!isUser && !(scrolling && now - scrolling.seenAt < 200)) return
    const box = event.target === document ? document.scrollingElement : event.target
    if (!box || isText(box)) return
    if (press) press.isScrolled = true
    if (scrolling?.el !== box) {
      flush()
      typing = undefined
      const key = ++sequence
      const target = event.target === document ? undefined : describe(box)
      scrolling = {
        el: box,
        read: () => ({
          type: 'scroll',
          key,
          target,
          x: Math.round(box.scrollLeft),
          y: Math.round(box.scrollTop)
        })
      }
    }
    scrolling.seenAt = now
    push(scrolling)
  })

  const begin = (event, point) => {
    press = { el: pick(event), x: point.clientX, y: point.clientY }
  }
  const end = (point, min, type) => {
    if (!press || press.endedAt) return
    const item = press
    item.endedAt = performance.now()
    const dx = Math.round(point.clientX - item.x)
    const dy = Math.round(point.clientY - item.y)
    if (Math.hypot(dx, dy) < min || item.isScrolled || !item.el) return
    if (type === 'drag' && (isText(item.el) || String(getSelection()))) return
    item.isDragged = true
    emit({ type, target: describe(item.el), x: Math.round(item.x), y: Math.round(item.y), dx, dy })
  }
  listen('pointerdown', (event) => event.pointerType === 'mouse' && !event.button && begin(event, event))
  listen('pointerup', (event) => event.pointerType === 'mouse' && !event.button && end(event, 10, 'drag'))
  listen('touchstart', (event) => event.touches.length === 1 && begin(event, event.touches[0]))
  listen('touchmove', () => (gestureAt = performance.now()))
  listen('touchend', (event) => {
    const [point] = event.changedTouches
    // 滚动事件会晚一帧到，先等它再判断是滑动还是滚动。
    const item = press
    if (point) setTimeout(() => press === item && end(point, 24, 'swipe'), 60)
  })
  listen('dragend', () => press && (press.endedAt ??= performance.now()))
  listen('drop', (event) => {
    const el = pick(event)
    if (press?.el && el) emit({ type: 'drag', target: describe(press.el), to: describe(el) })
    if (press) press.endedAt = performance.now()
  })
})()
