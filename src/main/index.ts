/** 主进程入口，桌面工作台与不受信任的调试页面使用不同浏览器分区。 */
import { dirname, join } from 'node:path'
import { app, BrowserWindow, dialog, Menu, shell, nativeTheme } from 'electron'
import icon from '@/assets/image/logo--wave.png?asset'
import { runtime } from '@/config/runtime'
import type { Destination } from '@/module/export'
import { channel } from '@/config/channel'
import { createExporter, createFolderPicker } from '@/main/lib/export'
import { getErrorCode, problem } from '@/main/lib/result'
import { createDesktopCertificate } from '@/main/module/certificate'
import { createAgent } from '@/main/module/mcp'
import { createWorkbench, registerRoute } from '@/main/module/workbench'

const isMac = process.platform === 'darwin'
let mainWindow: BrowserWindow | undefined

process.on('uncaughtException', (error) => {
  console.error('[WAVELOCK uncaughtException]', error)
})
process.on('unhandledRejection', (reason) => {
  console.error('[WAVELOCK unhandledRejection]', reason)
})

const launch = async () => {
  // macOS 的复制、粘贴和退出快捷键由应用菜单提供。
  Menu.setApplicationMenu(
    isMac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null
  )
  nativeTheme.themeSource = 'light'
  const window = new BrowserWindow({
    title: 'WAVELOCK · 锁频',
    icon,
    width: 1380,
    height: 880,
    minWidth: 820,
    minHeight: 560,
    show: false,
    backgroundColor: '#ffffff',
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 12, y: 12 },
    webPreferences: {
      preload: runtime.preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  mainWindow = window
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.session.setPermissionRequestHandler((_sender, _permission, callback) => callback(false))

  const selectFolder = async (folder: Destination['folder']) => {
    if (folder !== 'browse') return app.getPath(folder)
    const result = await dialog.showOpenDialog(window, {
      title: '选择保存位置',
      properties: ['openDirectory', 'createDirectory']
    })
    return result.canceled ? undefined : result.filePaths[0]
  }
  const exportFile = createExporter(selectFolder)
  const extraWindows = new Set<BrowserWindow>()
  const broadcastUpdate = (snapshot: unknown) => {
    if (!window.isDestroyed()) {
      window.webContents.send(channel.update, snapshot)
    }
    for (const extra of extraWindows) {
      if (!extra.isDestroyed()) {
        extra.webContents.send(channel.update, snapshot)
      }
    }
  }

  const workbench = await createWorkbench({
    system: {
      directory: app.getPath('userData'),
      ...(isMac
        ? {
            executable: process.execPath,
            args: [join(__dirname, 'system-proxy.js')],
            env: { ELECTRON_RUN_AS_NODE: '1' }
          }
        : { executable: join(__dirname, 'WAVELOCK.SystemProxy.exe') })
    },
    certificate: createDesktopCertificate(exportFile),
    exportFile,
    pickFolder: createFolderPicker(selectFolder),
    openFolder: async (path) => {
      if (await shell.openPath(path)) throw problem('OPEN_FOLDER', '无法打开录制文件夹。')
    },
    settingsPath: join(app.getPath('userData'), 'profiles-v3.json'),
    previousPath: join(app.getPath('userData'), 'profiles-v2.json'),
    firstPath: join(app.getPath('userData'), 'profiles.json'),
    legacyPath: join(app.getPath('userData'), 'settings.json'),
    getMaximized: () => !window.isDestroyed() && window.isMaximized(),
    getMainWindow: () => (window.isDestroyed() ? undefined : window),
    // Linux 没有这个接口，直接使用已安装的浏览器。
    getDefaultBrowser: async () =>
      process.platform === 'linux' ? '' : (await app.getApplicationInfoForProtocol('https://')).path,
    onRegisterWindow: (extra) => {
      extraWindows.add(extra)
      const cleanup = () => extraWindows.delete(extra)
      extra.once('closed', cleanup)
      return () => {
        extra.off('closed', cleanup)
        extraWindows.delete(extra)
      }
    },
    onChange: broadcastUpdate,
    onUsbEvent: (event) => {
      if (!window.isDestroyed()) {
        window.webContents.send(channel.usbEvent, event)
      }
    },
    openProject: async (value) => {
      const url = new URL(value)
      if (
        url.protocol !== 'https:' ||
        url.hostname !== '127.0.0.1' ||
        !url.port ||
        url.username ||
        url.password
      ) {
        throw problem('BAD_PREVIEW', '本地调试地址无效。')
      }
      await shell.openExternal(url.href)
    },
    openExtension: async () => {
      const path = app.isPackaged
        ? join(isMac ? process.resourcesPath : dirname(process.execPath), '浏览器扩展')
        : join(app.getAppPath(), 'extension')
      const failure = await shell.openPath(path)
      if (failure) throw problem('EXTENSION_PATH', '扩展目录不可用，请检查安装文件。')
    }
  })
  const path = join(app.getPath('userData'), 'mcp-session.json')
  const args = [join(__dirname, 'mcp.js'), path]
  const agent = createAgent({
    workbench,
    path,
    config: app.isPackaged
      ? { command: process.execPath, args, env: { ELECTRON_RUN_AS_NODE: '1' } }
      : { command: 'node', args },
    send: (event) => {
      if (window.isDestroyed()) return
      if (event.type === 'task' && event.action === 'confirm') {
        if (window.isMinimized()) window.restore()
        window.show()
      }
      window.webContents.send(channel.mcpEvent, event)
    },
    sync: (state) => {
      if (!window.isDestroyed()) window.webContents.send(channel.update, state)
    }
  })
  const unregister = registerRoute(window, workbench, agent, extraWindows)
  window.on('maximize', workbench.schedule)
  window.on('unmaximize', workbench.schedule)
  // 代理进程仍在服务时先归还系统配置，异常退出由守护程序的管道断开兜底。
  let isClosing = false
  window.on('close', (event) => {
    if (isClosing) return event.preventDefault()
    const release = workbench.releaseSystem()
    if (!release) return
    event.preventDefault()
    isClosing = true
    void release
      .catch((error) => console.error('关闭系统代理失败', getErrorCode(error)))
      .finally(() => {
        if (!window.isDestroyed()) window.destroy()
      })
  })
  window.once('closed', () => {
    agent.dispose()
    unregister()
    workbench.dispose()
    mainWindow = undefined
    app.quit()
  })
  window.once('ready-to-show', () => window.show())
  if (!app.isPackaged && runtime.rendererUrl) {
    await window.loadURL(runtime.rendererUrl)
    window.setTitle('WAVELOCK · 开发版')
  } else {
    await window.loadFile(runtime.rendererFile)
  }
  await agent.restore()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) {
      mainWindow.restore()
    }
    mainWindow?.focus()
  })
  app
    .whenReady()
    .then(launch)
    .catch((error) => {
      console.error('启动失败', getErrorCode(error))
      dialog.showErrorBox('WAVELOCK', 'WAVELOCK 无法启动，请检查安装文件是否完整。')
      app.quit()
    })
}
