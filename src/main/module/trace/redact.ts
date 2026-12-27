/** 录制内容的脱敏。密码在写入前就隐藏，登录凭据在导出时默认去掉。 */
import type { TraceBody, TraceEvent } from '@/module/trace'
import type { Fields } from '@/type/traffic'

const hidden = '（已隐藏）'
const password = 'passw(?:or)?d|passwd|pwd|passcode|cvv|cvc|card_?num(?:ber)?'
const credential =
  password +
  '|token|secret|credential|authorization|api_?key|access_?key|session_?(?:id|key)|cookie|signature|jwt|ticket'

/** 能认出同一台设备或同一次会话的编号，不是登录凭据，但也不该发给别人 */
const device =
  'baiduid|cproid|cuid|udid|bdid|imei|idfa|oaid|gaid|openid|unionid|_ga|_gid|(?:device|visitor|android)_?id|fingerprint'
const sessionName = new RegExp(
  '^(?:' + device + ')$|(?:^|[_-])(?:sid|isid|psid|ssid|did|uuid|guid|' + device + ')$',
  'i'
)
const credentialName = new RegExp(credential, 'i')

/** 只替换值本身，不重新序列化，避免长整数和原有格式被改动。 */
const createCleaner = (names: string, isExact = false) => {
  const edge = isExact ? '' : '[^"\\\\]{0,80}'
  const around = isExact ? '' : '[^=&?#;\\s"<>]{0,80}'
  const json = new RegExp(
    '("' + edge + '(?:' + names + ')' + edge + '"\\s*:\\s*)(?:"(?:[^"\\\\]|\\\\.)*"|-?\\d[\\d.eE+-]*)',
    'gi'
  )
  const escaped = new RegExp(
    '(\\\\"' + edge + '(?:' + names + ')' + edge + '\\\\"\\s*:\\s*)\\\\"[^"\\\\]*\\\\"',
    'gi'
  )
  const query = new RegExp('((?:^|[?&#;])' + around + '(?:' + names + ')' + around + '=)[^&#\\s"<>]*', 'gi')
  const part = new RegExp(
    '(name="' +
      edge +
      '(?:' +
      names +
      ')' +
      edge +
      '"[^\\r\\n]*(?:\\r?\\n[^\\r\\n]+)*\\r?\\n\\r?\\n)[^\\r\\n]*',
    'gi'
  )
  return (text: string) =>
    text
      .replace(json, '$1"' + hidden + '"')
      .replace(escaped, '$1\\"' + hidden + '\\"')
      .replace(query, '$1' + hidden)
      .replace(part, '$1' + hidden)
}
const hidePasswords = createCleaner(password)
const hideNamed = createCleaner(credential)
const hideDevices = createCleaner(device, true)
const hideCredentials = (text: string) =>
  hideNamed(text)
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, hidden)
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 ' + hidden)

/** 一长串字母数字混排的值多半是令牌、签名或设备编号。标准 UUID 常是业务编号，不算在内。 */
const isRandom = (value: string) =>
  /^[\w+/=.:-]{24,}$/.test(value) &&
  /\d/.test(value) &&
  /[a-z]/i.test(value) &&
  !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value) &&
  !/\.[a-z]{2,5}$/i.test(value)
const decode = (value: string) => {
  try {
    return decodeURIComponent(value.replaceAll('+', '%20'))
  } catch {
    return value
  }
}
/** 逐个检查网址参数，参数里再套的 JSON 和网址也一起处理。 */
const cleanUrl = (url: string, onHide?: (value: string) => void, depth = 0): string =>
  hideCredentials(
    url.replace(/([?&#])([^=&?#]+)=([^&#]*)/g, (whole, mark: string, name: string, raw: string) => {
      const value = decode(raw)
      const hide = () => {
        onHide?.(value)
        return mark + name + '=' + hidden
      }
      if (!value || value === hidden) return whole
      if (credentialName.test(name) || sessionName.test(name)) return hide()
      if (depth < 3 && /^https?:\/\//i.test(value)) {
        const next = cleanUrl(value, onHide, depth + 1)
        return next === value ? whole : mark + name + '=' + encodeURIComponent(next)
      }
      if (/^[[{]/.test(value)) {
        const next = hideDevices(hideCredentials(value))
        return next === value ? whole : mark + name + '=' + encodeURIComponent(next)
      }
      return isRandom(value.replaceAll(' ', '+')) ? hide() : whole
    })
  )

const secretHeader = /cookie|authorization|token|secret|api-?key|session|csrf|xsrf|signature|credential/i

const mapBody = (body: TraceBody, clean: (text: string) => string, headers = (value: Fields) => value) => ({
  requestHeaders: headers(body.requestHeaders),
  requestBody: clean(body.requestBody),
  responseHeaders: headers(body.responseHeaders),
  responseBody: clean(body.responseBody),
  ...(body.messages && { messages: body.messages.map((item) => ({ ...item, text: clean(item.text) })) })
})
const cleanBody = (body: TraceBody): TraceBody => mapBody(body, hidePasswords)

/** 导出用的脱敏。先从所有网址里找出要隐藏的值，同一个值出现在正文、日志或其他参数里时也一并隐藏。 */
const createSharer = (urls: string[]) => {
  const known = new Set<string>()
  const remember = (value: string) => {
    for (const part of value.match(/[\w-]{16,}/g) ?? [])
      if (/\d/.test(part) && known.size < 10_000) known.add(part)
  }
  for (const url of urls) cleanUrl(url, remember)
  // 先跳过转义字符，%3D 后面的内容才不会和它连成一个词。
  const hideKnown = (text: string) =>
    text.replace(/%(?:25)*[\da-f]{2}|\\u[\da-f]{4}|[\w-]{16,}/gi, (part) => (known.has(part) ? hidden : part))
  const url = (value: string) => hideKnown(cleanUrl(value))
  const content = (value: string) => hideKnown(hideDevices(hideCredentials(value)))
  const inline = (value: string) => content(value.replace(/https?:\/\/[^\s"'<>]+/g, (item) => cleanUrl(item)))
  const headers = (fields: Fields): Fields =>
    Object.fromEntries(
      Object.entries(fields).map(([name, value]) => [name, secretHeader.test(name) ? hidden : inline(value)])
    )
  return {
    url,
    body: (body: TraceBody): TraceBody => mapBody(body, content, headers),
    event: (event: TraceEvent): TraceEvent => {
      const next = { ...event }
      if (next.url) next.url = url(next.url)
      if (next.frame) next.frame = url(next.frame)
      for (const key of ['text', 'value', 'error'] as const) {
        const value = next[key]
        if (typeof value === 'string') next[key] = inline(value)
      }
      return next
    }
  }
}

export { cleanBody, createSharer, hideCredentials, hidePasswords }
