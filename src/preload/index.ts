/** 只向本地工作台暴露类型明确的动作，调试窗口不加载此脚本。 */
import { contextBridge, ipcRenderer } from 'electron'
import { channel } from '@/config/channel'
import type { AgentEvent } from '@/module/mcp'
import type { Desktop, Update } from '@/module/workbench'

const desktop: Desktop = {
  debug: (command) => ipcRenderer.invoke(channel.debug, command),
  mcp: (input) => ipcRenderer.invoke(channel.mcp, input),
  onMcp: (handler) => {
    const receive = (_event: Electron.IpcRendererEvent, event: AgentEvent) => handler(event)
    ipcRenderer.on(channel.mcpEvent, receive)
    return () => ipcRenderer.off(channel.mcpEvent, receive)
  },
  snapshot: () => ipcRenderer.invoke(channel.snapshot),
  run: (command) => ipcRenderer.invoke(channel.run, command),
  preview: (text) => ipcRenderer.invoke(channel.preview, text),
  inspect: (input) => ipcRenderer.invoke(channel.inspect, input),
  detail: (id, side) => ipcRenderer.invoke(channel.detail, id, side),
  subscribe: (onChange) => {
    const receive = (_event: Electron.IpcRendererEvent, state: Update) => onChange(state)
    ipcRenderer.on(channel.update, receive)
    return () => ipcRenderer.off(channel.update, receive)
  }
}

contextBridge.exposeInMainWorld('wavelock', desktop)
