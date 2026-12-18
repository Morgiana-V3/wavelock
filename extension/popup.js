/** 只切换当前浏览器普通窗口的 PAC 设置，不申请标签、网页、历史或站点访问权限。 */
const settings = chrome.proxy.settings
const form = document.querySelector('#connect')
const port = document.querySelector('#port')
const onlyHttps = document.querySelector('#only-https')
const apply = document.querySelector('#apply')
const stop = document.querySelector('#disconnect')
const statusLabel = document.querySelector('#status')
const error = document.querySelector('#error')
const hint = document.querySelector('#hint')
const help = document.querySelector('#help')
const anchor = document.querySelector('.help')
const initialHint = hint.textContent
const scope = 'regular_only'

const notify = (message = '') => {
  error.textContent = message
  error.hidden = !message
}

let connectedEndpoint = ''
// 规则变动由扩展自动同步。只有用户修改了端口或接入范围才强调操作按钮。
const updateAction = () => {
  const path = onlyHttps.checked ? '/https.pac' : '/proxy.pac'
  const unchanged = connectedEndpoint === 'http://127.0.0.1:' + port.value + path
  apply.classList.toggle('is-refresh', unchanged)
  apply.textContent = !connectedEndpoint ? '按规则接入' : unchanged ? '手动刷新' : '应用更改'
}
const showSync = async () => {
  const expected = connectedEndpoint
  if (!expected) return
  const endpoint = await chrome.runtime.sendMessage('syncStatus').catch(() => '')
  if (connectedEndpoint !== expected) return
  const ready = endpoint === expected
  statusLabel.textContent = ready ? '自动同步中' : '等待代理'
  statusLabel.classList.toggle('is-active', ready)
  hint.textContent = ready
    ? '规则和 HTTPS 范围会自动同步，刷新原网页即可。结束时点「断开并恢复」。'
    : '先启动同端口的 WAVELOCK 代理。使用旧版桌面端时可点「手动刷新」。'
}

const update = () => {
  settings.get({ incognito: false }, (config) => {
    if (chrome.runtime.lastError) {
      statusLabel.textContent = '无法读取'
      notify('浏览器未允许更改代理设置。')
      return
    }
    const connected = config.levelOfControl === 'controlled_by_this_extension'
    const blocked = !connected && config.levelOfControl !== 'controllable_by_this_extension'
    connectedEndpoint = ''
    statusLabel.textContent = connected ? '等待代理' : '未接入'
    statusLabel.classList.remove('is-active')
    stop.hidden = !connected
    stop.disabled = false
    apply.disabled = blocked
    updateAction()
    hint.textContent = connected ? '正在连接 WAVELOCK。结束时点「断开并恢复」。' : initialHint
    if (blocked) {
      statusLabel.textContent = '无法设置'
      notify('代理由其他扩展或管理策略控制，请先确认当前浏览器的设置。')
      return
    }
    if (connected && config.value.pacScript?.url) {
      const url = new URL(config.value.pacScript.url)
      port.value = url.port
      onlyHttps.checked = url.pathname === '/https.pac'
      connectedEndpoint = url.origin + url.pathname
      updateAction()
      void showSync()
    }
  })
}

const complete = () => {
  notify(chrome.runtime.lastError ? '未能更新设置，请检查浏览器代理权限。' : '')
  update()
}

anchor.addEventListener('mouseenter', () => (hint.hidden = false))
anchor.addEventListener('mouseleave', () => (hint.hidden = true))
help.addEventListener('focus', () => (hint.hidden = false))
help.addEventListener('click', () => (hint.hidden = false))
help.addEventListener('blur', () => (hint.hidden = true))
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || hint.hidden) return
  event.preventDefault()
  hint.hidden = true
})
onlyHttps.addEventListener('change', updateAction)
port.addEventListener('input', () => {
  updateAction()
  if (!port.hasAttribute('aria-invalid')) return
  port.removeAttribute('aria-invalid')
  notify()
})

form.addEventListener('submit', (event) => {
  event.preventDefault()
  const number = Number(port.value)
  if (!/^[0-9]{4,5}$/.test(port.value) || number < 1024 || number > 65535) {
    port.setAttribute('aria-invalid', 'true')
    port.focus()
    notify('请填写 1024 到 65535 之间的端口。')
    return
  }
  apply.disabled = true
  stop.disabled = true
  const path = onlyHttps.checked ? '/https.pac' : '/proxy.pac'
  const url = 'http://127.0.0.1:' + number + path + '?v=' + Date.now()
  settings.set({ scope, value: { mode: 'pac_script', pacScript: { url, mandatory: false } } }, complete)
})

stop.addEventListener('click', () => {
  apply.disabled = true
  stop.disabled = true
  settings.clear({ scope }, complete)
})
update()
const timer = setInterval(showSync, 1000)
window.addEventListener('pagehide', () => clearInterval(timer), { once: true })
