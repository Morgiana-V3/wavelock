/** 请求行和详情共用同一份脱敏地址。选择复制时才按请求编号读取相应标头或正文。 */
import { Copy, Terminal } from 'lucide-vue-next'
import type { Traffic } from '@/type/traffic'
import { toast } from '@/renderer/component/Toast'
import { copy } from './copy'
import { copyItem, items, openMenu, selectedText, type MenuItem } from './menu'
import { curlFor, fieldText } from './request-table'
import { hintFor } from './payload'

const urlItems = (row: Traffic) => {
  const url = URL.parse(row.url)
  const curl = curlFor(row)
  return items(
    url?.search ? copyItem('复制无参数网址', row.url.split('?')[0]) : false,
    url?.hostname ? copyItem('复制域名', url.hostname) : false,
    url && row.method !== 'CONNECT' && copyItem('复制路径', url.pathname),
    url?.search ? copyItem('复制查询参数', url.search.slice(1)) : false,
    curl
      ? {
          label: '复制为 cURL（PowerShell）',
          icon: Terminal,
          run: () => copy(curl, '已复制脱敏网址的 cURL 命令')
        }
      : false
  )
}

const addressMenu = (event: MouseEvent, row: Traffic) => {
  const selection = selectedText(event)
  openMenu(
    event,
    '请求地址',
    [selection ? copyItem('复制选中内容', selection) : false, copyItem('复制网址', row.url)],
    urlItems(row)
  )
}
const copyDetail = async (id: string, request: boolean, body: boolean) => {
  const reply = await window.wavelock.detail(id, body ? (request ? 'request' : 'response') : 'none')
  if (!reply.success) return toast(reply.message)
  const detail = reply.data
  const headers = request ? detail.requestHeaders : detail.responseHeaders
  if (!body) {
    const text = fieldText(Object.entries(headers))
    return text ? copy(text) : toast('没有可复制的标头')
  }
  const preview = request ? detail.requestPreview : detail.responsePreview
  if (preview) return toast('reason' in preview ? hintFor(preview.reason) : '请在图片预览上右键复制')
  const text = request ? detail.requestBody : detail.responseBody
  return text ? copy(text) : toast(request ? '无请求体' : '无响应体')
}
const moreCopies = (row: Traffic): MenuItem => {
  const canRespond = row.status !== null && row.status > 0 && row.method !== 'CONNECT'
  const hasBody = canRespond && row.method !== 'HEAD' && ![204, 205, 304].includes(row.status ?? 0)
  return {
    label: '复制更多',
    icon: Copy,
    children: items(
      ...urlItems(row),
      { label: '复制请求头', separator: true, icon: Copy, run: () => copyDetail(row.id, true, false) },
      row.method !== 'CONNECT' &&
        !['HEAD', 'GET'].includes(row.method) && {
          label: '复制请求体',
          icon: Copy,
          run: () => copyDetail(row.id, true, true)
        },
      canRespond && { label: '复制响应头', icon: Copy, run: () => copyDetail(row.id, false, false) },
      hasBody &&
        row.resource !== 'image' && {
          label: '复制响应体',
          icon: Copy,
          run: () => copyDetail(row.id, false, true)
        }
    )
  }
}

export { addressMenu, moreCopies }
