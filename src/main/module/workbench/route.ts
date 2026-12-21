/** 限制调用方为工作台主框架，在进程边界校验全部输入。 */
import { debugInput } from '@/module/debug'
import { dialog, ipcMain, type IpcMainInvokeEvent, type BrowserWindow } from 'electron'
import { z } from 'zod'
import { limit } from '@/config/limit'
import { channel } from '@/config/channel'
import { problem, reply } from '@/main/lib/result'
import type { Agent } from '@/main/module/mcp'
import { control } from '@/module/mcp'
import { commandSchema } from '@/module/workbench'
import type { Workbench } from './service'
import { openInspector } from './weinre'

/** 在本地工作台挂载有限的命令集合。 */
const registerRoute = (window: BrowserWindow, workbench: Workbench, agent: Agent) => {
  const check = (event: IpcMainInvokeEvent) => {
    if (
      window.isDestroyed() ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    ) {
      throw problem('INVALID_SOURCE', '请求来源无效。')
    }
  }

  const controlWindow = (action: 'minimize' | 'maximize' | 'close') => {
    if (action === 'close') return window.close()
    if (action === 'minimize') return window.minimize()
    if (window.isMaximized()) return window.unmaximize()
    window.maximize()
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
      if (command.kind === 'directory' && !command.clear) {
        const selected = await dialog.showOpenDialog(window, {
          title: command.output
            ? command.original
              ? '选择原文输出目录（可能含账号凭据，仅限本次会话）'
              : '选择本次调试的脱敏报文目录'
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
  ipcMain.handle(channel.run, (event, input: unknown) =>
    reply('run', async () => {
      check(event)
      const result = commandSchema.safeParse(input)
      if (!result.success) throw problem('INVALID_INPUT', '请检查网址、规则路径和响应格式。')
      const command = result.data
      if (command.kind === 'window') {
        controlWindow(command.action)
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
    ipcMain.removeHandler(channel.run)
  }
}
export { registerRoute }
