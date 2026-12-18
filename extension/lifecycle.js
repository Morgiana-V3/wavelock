/** 接入后仅在原端口更新 PAC 版本。断开或其他扩展接管时立即停止同步。 */
const settings = chrome.proxy.settings
const scope = 'regular_only'
let channel
let retry
let generation = 0

const read = async () => {
  const config = await settings.get({ incognito: false })
  if (config.levelOfControl !== 'controlled_by_this_extension') return
  const url = URL.parse(config.value.pacScript?.url ?? '')
  if (url?.origin !== 'http://127.0.0.1:' + url?.port || !/^\/(proxy|https)\.pac$/.test(url.pathname)) return
  return url
}
const stop = () => {
  clearTimeout(retry)
  const previous = channel
  channel = undefined
  previous?.socket.close()
}

const refresh = async (current, version) => {
  const url = await read()
  if (!url || channel !== current || url.origin + url.pathname !== current.endpoint) return
  if (url.searchParams.get('v') !== version) {
    url.search = '?v=' + version
    await settings.set({
      scope,
      value: { mode: 'pac_script', pacScript: { url: url.href, mandatory: false } }
    })
  }
  current.ready = true
}

const connect = async () => {
  const id = ++generation
  const url = await read()
  if (id !== generation) return
  if (!url) return stop()
  const endpoint = url.origin + url.pathname
  if (channel?.endpoint === endpoint) return
  stop()
  const mode = url.pathname === '/https.pac' ? 'https' : 'rules'
  const socket = new WebSocket('ws://' + url.host + '/wavelock/sync/' + mode)
  const current = { socket, endpoint, ready: false }
  channel = current
  let pending = Promise.resolve()
  socket.onmessage = ({ data }) => {
    if (typeof data !== 'string' || !/^v\d{1,20}$/.test(data)) return
    pending = pending
      .then(() => refresh(current, data.slice(1)))
      .catch(() => {
        console.warn('未能自动更新 WAVELOCK 规则。')
        socket.close()
      })
  }
  socket.onclose = () => {
    if (channel !== current) return
    channel = undefined
    retry = setTimeout(reconcile, 3000)
  }
}

const reconcile = () =>
  connect().catch(() => {
    stop()
    console.warn('无法读取代理设置，已停止同步。')
  })
settings.onChange.addListener(reconcile)
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || message !== 'syncStatus') return
  reconcile()
  reply(channel?.ready ? channel.endpoint : '')
})
chrome.runtime.onStartup.addListener(() => {
  generation++
  stop()
  settings.clear({ scope }).catch(() => console.warn('无法清除 WAVELOCK 临时代理，请在扩展中手动断开。'))
})
