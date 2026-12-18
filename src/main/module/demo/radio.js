/** 示例电台发起真实的 GET 和 POST，并直接显示 Mock 改写的结果。 */
const element = (name) => document.getElementById(name)

const request = async (url, options) => {
  try {
    const response = await fetch(url, options)
    const data = await response.json()
    element('result').textContent = `${response.status} · ${data?.message ?? url}`
    if (!response.ok) return

    if (url.startsWith('/api/program')) {
      element('title').textContent = data?.title ?? JSON.stringify(data)
      element('program').textContent = [data?.host, data?.frequency].filter(Boolean).join(' · ')
    }
    if (typeof data?.likes === 'number') {
      element('count').textContent = data.likes
    }
  } catch {
    element('result').textContent = '未收到 JSON 响应，请查看工作台。'
  }
}

const refresh = () => request('/api/program?station=986')
element('refresh').onclick = refresh
element('like').onclick = () =>
  request('/api/like', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ station: 986 })
  })
element('offline').onclick = () => request('/api/offline')
refresh()
