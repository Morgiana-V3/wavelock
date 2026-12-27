/** 查找本机已安装的 Chrome 或 Edge，并以独立资料目录、显式代理和调试管道启动。 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { problem } from '@/main/lib/result'

type Channel = 'auto' | 'chrome' | 'edge' | 'external'

const candidates = (channel: Channel) => {
  const env = process.env
  const list: { channel: 'chrome' | 'edge'; path: string }[] = []
  const add = (kind: 'chrome' | 'edge', ...paths: (string | undefined)[]) => {
    if (channel !== 'auto' && channel !== 'external' && channel !== kind) return
    for (const path of paths) if (path) list.push({ channel: kind, path })
  }
  if (process.platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean) as string[]
    add('chrome', ...roots.map((root) => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')))
    add('edge', ...roots.map((root) => join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')))
  } else if (process.platform === 'darwin') {
    add('chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    add('edge', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')
  } else {
    add(
      'chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser'
    )
    add('edge', '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable')
  }
  return list
}

/** WAVELOCK_BROWSER 可指定其他 Chromium 内核浏览器的可执行文件。 */
const findBrowser = (channel: Channel) => {
  const custom = process.env.WAVELOCK_BROWSER
  if (custom && (channel === 'auto' || channel === 'external')) {
    if (!existsSync(custom)) throw problem('NO_BROWSER', 'WAVELOCK_BROWSER 指向的浏览器不存在。')
    return { channel: 'custom' as const, path: custom }
  }
  const found = candidates(channel).find((item) => existsSync(item.path))
  if (!found)
    throw problem(
      'NO_BROWSER',
      channel === 'edge'
        ? '未找到 Microsoft Edge。'
        : channel === 'chrome'
          ? '未找到 Google Chrome。'
          : '未找到 Chrome 或 Edge。'
    )
  return found
}

type Launch = {
  path: string
  profileDir: string
  proxyPort?: number
  pacUrl?: string
  bypass: string[]
  width: number
  height: number
  /** 省略时打开浏览器自带的新标签页 */
  startUrl?: string
}

/**
 * 不使用 --enable-automation，并关闭 AutomationControlled，让登录页按普通浏览器对待。
 * 资料目录与日常浏览器隔离，可以保留登录态以便复测。
 */
const launchBrowser = (options: Launch) => {
  const args = [
    '--remote-debugging-pipe',
    '--user-data-dir=' + options.profileDir,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-search-engine-choice-screen',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-blink-features=AutomationControlled',
    // 窗口被编辑器等遮挡时 Chrome 会把页面视为隐藏并停止渲染，Agent 的点击和截图随之失效。
    '--disable-features=CalculateNativeWinOcclusion',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--window-size=' + options.width + ',' + options.height
  ]
  if (options.pacUrl) {
    args.push('--proxy-pac-url=' + options.pacUrl)
  } else if (options.proxyPort) {
    args.push('--proxy-server=http://127.0.0.1:' + options.proxyPort)
    // Chrome 默认让 localhost 直连，<-loopback> 让本机地址也走当前代理规则。
    const bypass = options.bypass.includes('<local>') ? options.bypass : [...options.bypass, '<-loopback>']
    args.push('--proxy-bypass-list=' + bypass.join(';'))
  }
  if (options.startUrl) args.push(options.startUrl)
  const child: ChildProcess = spawn(options.path, args, {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    windowsHide: false
  })
  const input = child.stdio[3] as Writable | null
  const output = child.stdio[4] as Readable | null
  if (!input || !output) {
    child.kill()
    throw problem('LAUNCH_FAILED', '无法连接刚启动的浏览器，请重试。')
  }
  return { child, input, output, args }
}

export type { Channel }
export { findBrowser, launchBrowser }
