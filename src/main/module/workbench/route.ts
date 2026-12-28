/** 限制调用方为工作台主框架，在进程边界校验全部输入。 */
import { debugInput } from '@/module/debug'
import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { limit } from '@/config/limit'
import { channel } from '@/config/channel'
import { problem, reply } from '@/main/lib/result'
import type { Agent } from '@/main/module/mcp'
import { control } from '@/module/mcp'
import { traceEventId, traceId } from '@/module/trace'
import { commandSchema } from '@/module/workbench'
import type { Workbench } from './service'
import { openInspector } from './weinre'

/** 在本地工作台（及分离出来的内置调试浏览器窗口）挂载有限的命令集合。 */
const registerRoute = (
  window: BrowserWindow,
  workbench: Workbench,
  agent: Agent,
  extraWindows?: Set<BrowserWindow>
) => {
  const isAuthorized = (event: IpcMainInvokeEvent) => {
    if (
      !window.isDestroyed() &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame
    ) {
      return true
    }
    if (extraWindows) {
      for (const extra of extraWindows) {
        if (
          !extra.isDestroyed() &&
          event.sender === extra.webContents &&
          event.senderFrame === extra.webContents.mainFrame
        ) {
          return true
        }
      }
    }
    return false
  }

  const check = (event: IpcMainInvokeEvent) => {
    if (!isAuthorized(event)) {
      throw problem('INVALID_SOURCE', '请求来源无效。')
    }
  }

  const controlWindow = (event: IpcMainInvokeEvent, action: 'minimize' | 'maximize' | 'close') => {
    const target = BrowserWindow.fromWebContents(event.sender) ?? window
    if (target.isDestroyed()) return
    if (action === 'close') return target.close()
    if (action === 'minimize') return target.minimize()
    if (target.isMaximized()) return target.unmaximize()
    target.maximize()
  }

  ipcMain.handle(channel.debug, (event, input: unknown) =>
    reply('debug', async () => {
      check(event)
      const command = debugInput.parse(input)
      if (command.kind === 'plugin' && !command.remove) {
        const result = await dialog.showOpenDialog(window, {
          title: '仅选择可信的 whistle.* 插件包目录，将以当前用户身份运行 Node 代码',
          properties: ['openDirectory']
        })
        if (result.canceled || !result.filePaths[0]) return workbench.debug({ kind: 'state' })
        return workbench.debug({ ...command, path: result.filePaths[0] })
      }
      if (command.kind === 'weinre') {
        await openInspector(window, workbench.pages, command.id)
        return {}
      }
      if (command.kind === 'usbAdb' && !command.clear) {
        const picked = await dialog.showOpenDialog(window, {
          title: '选择本机 ADB 可执行文件',
          properties: ['openFile'],
          filters: process.platform === 'win32' ? [{ name: 'ADB 可执行文件', extensions: ['exe'] }] : []
        })
        if (picked.canceled || !picked.filePaths[0]) return workbench.debug({ kind: 'usbStatus' })
        return workbench.debug({ ...command, path: picked.filePaths[0] })
      }
      if (command.kind === 'directory' && !command.clear) {
        const selected = await dialog.showOpenDialog(window, {
          title: command.output
            ? command.original
              ? '选择本次调试的原文输出目录（保留原始编码与报头）'
              : '选择本次调试的报文目录'
            : '选择允许规则映射的资源目录',
          properties: ['openDirectory']
        })
        if (selected.canceled || !selected.filePaths[0]) return workbench.debug({ kind: 'state' })
        return workbench.debug({ ...command, path: selected.filePaths[0] })
      }
      return workbench.debug(command)
    })
  )
  ipcMain.handle(channel.mcp, (event, input: unknown) =>
    reply('mcp', () => {
      check(event)
      const parsed = control.safeParse(input)
      if (!parsed.success) throw problem('INVALID_INPUT', '接入设置无效。')
      return agent.control(parsed.data)
    })
  )
  ipcMain.handle(channel.snapshot, (event) =>
    reply('snapshot', () => {
      check(event)
      return workbench.snapshot()
    })
  )
  const source = z.string().max(limit.settingsBytes)
  const inspection = z.object({
    url: z
      .string()
      .max(limit.urlChars)
      .regex(/^(?:https?|wss?|tunnel):\/\//i),
    method: z.string().regex(/^[A-Z]{1,24}$/),
    text: source.optional()
  })
  ipcMain.handle(channel.preview, (event, value: unknown) =>
    reply('preview', () => {
      check(event)
      return workbench.preview(source.parse(value))
    })
  )
  ipcMain.handle(channel.inspect, (event, value: unknown) =>
    reply('inspect', () => {
      check(event)
      return workbench.inspect(inspection.parse(value))
    })
  )
  ipcMain.handle(channel.detail, (event, id: unknown, side: unknown) =>
    reply('detail', () => {
      check(event)
      if (typeof id !== 'string') throw problem('INVALID_ID', '请求标识无效。')
      return workbench.detail(id, z.enum(['none', 'request', 'response', 'both']).optional().parse(side))
    })
  )
  ipcMain.handle(channel.trace, (event, id: unknown) =>
    reply('trace', async () => {
      check(event)
      const key = traceId.parse(id)
      return { ...(await workbench.traces.read(key)), folder: workbench.traces.getFolder(key) }
    })
  )
  ipcMain.handle(channel.traceDetail, (event, id: unknown, item: unknown) =>
    reply('traceDetail', () => {
      check(event)
      return workbench.traces.readEvent(traceId.parse(id), traceEventId.parse(item))
    })
  )
  ipcMain.handle(channel.still, (event, surface: unknown) =>
    reply('still', () => {
      check(event)
      return workbench.managed.still(z.enum(['embedded', 'detached']).parse(surface))
    })
  )
  ipcMain.handle(channel.run, (event, input: unknown) =>
    reply('run', async () => {
      check(event)
      const result = commandSchema.safeParse(input)
      if (!result.success) throw problem('INVALID_INPUT', '请检查网址、规则路径和响应格式。')
      const command = result.data
      if (command.kind === 'window') {
        controlWindow(event, command.action)
      } else {
        await workbench.run(command)
      }
      return null
    })
  )
  return () => {
    ipcMain.removeHandler(channel.debug)
    ipcMain.removeHandler(channel.mcp)
    ipcMain.removeHandler(channel.snapshot)
    ipcMain.removeHandler(channel.preview)
    ipcMain.removeHandler(channel.inspect)
    ipcMain.removeHandler(channel.detail)
    ipcMain.removeHandler(channel.still)
    ipcMain.removeHandler(channel.trace)
    ipcMain.removeHandler(channel.traceDetail)
    ipcMain.removeHandler(channel.run)
  }
}
export { registerRoute }
