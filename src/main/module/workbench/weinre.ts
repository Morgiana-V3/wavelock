/** 私有检查窗口没有工作台预加载脚本。只有本窗口能访问客户端通道。 */
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { BrowserWindow, session } from 'electron'
import type { Pages } from '../engine/pages'

const openInspector = async (parent: BrowserWindow, pages: Pages, id: string) => {
  if (pages.focus(id)) return
  const selected = pages.inspect(id).find((item) => item.id === id)
  if (!selected?.weinre) throw new Error('请先刷新启用了 Weinre 的本地开发页')
  const target = randomUUID(),
    client = randomUUID()
  const worker = new Worker(join(__dirname, 'weinre-worker.cjs'), { workerData: { target, client } })
  let view: BrowserWindow | undefined
  const close = () => {
    if (view && !view.isDestroyed()) view.destroy()
    void worker.terminate()
  }
  worker.on('error', close)
  try {
    const [port] = await once(worker, 'message', { signal: AbortSignal.timeout(5000) })
    if (!Number.isInteger(port) || parent.isDestroyed()) throw new Error('页面调试已结束')
    const origin = 'http://127.0.0.1:' + port
    const isolated = session.fromPartition('weinre-' + client)
    await isolated.setProxy({ mode: 'direct' })
    isolated.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    isolated.setPermissionCheckHandler(() => false)
    isolated.webRequest.onBeforeSendHeaders((details, respond) => {
      if (!details.url.startsWith(origin + '/')) return respond({ cancel: true })
      respond({ requestHeaders: { ...details.requestHeaders, 'X-Wavelock-View': client } })
    })
    view = new BrowserWindow({
      parent,
      width: 1120,
      height: 760,
      show: false,
      autoHideMenuBar: true,
      webPreferences: { session: isolated, nodeIntegration: false, contextIsolation: true, sandbox: true }
    })
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.webContents.on('will-navigate', (event) => event.preventDefault())
    const detach = pages.attach(id, { port, target, close, focus: () => view?.focus() })
    view.once('closed', () => {
      detach()
      void worker.terminate()
    })
    await view.loadURL(origin + '/client/#' + id)
    view.show()
  } catch {
    close()
    throw new Error('无法打开 Weinre，请刷新项目页面后重试')
  }
}
export { openInspector }
