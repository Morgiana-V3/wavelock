/** 查找本机已安装的 Chromium 内核浏览器，并以独立资料目录、显式代理和调试管道启动。 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { problem } from '@/main/lib/result'
import type { BrowserId } from '@/module/browser'

/** external 使用电脑的默认浏览器，默认浏览器不是 Chromium 内核时使用已安装的第一个。 */
type Channel = 'auto' | 'external' | BrowserId
type Browser = { id: BrowserId; name: string; path: string }

/** Firefox 和 Safari 不支持 Chromium 的调试协议，不在此列。 */
const known: { id: BrowserId; name: string; win: string[]; mac: string; linux: string[] }[] = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    win: ['Google/Chrome/Application/chrome.exe'],
    mac: 'Google Chrome',
    linux: ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
  },
  {
    id: 'edge',
    name: 'Microsoft Edge',
    win: ['Microsoft/Edge/Application/msedge.exe'],
    mac: 'Microsoft Edge',
    linux: ['microsoft-edge', 'microsoft-edge-stable']
  },
  {
    id: 'brave',
    name: 'Brave',
    win: ['BraveSoftware/Brave-Browser/Application/brave.exe'],
    mac: 'Brave Browser',
    linux: ['brave-browser', 'brave']
  },
  {
    id: 'vivaldi',
    name: 'Vivaldi',
    win: ['Vivaldi/Application/vivaldi.exe'],
    mac: 'Vivaldi',
    linux: ['vivaldi', 'vivaldi-stable']
  },
  {
    id: 'opera',
    name: 'Opera',
    win: ['Opera/opera.exe', 'Programs/Opera/opera.exe'],
    mac: 'Opera',
    linux: ['opera']
  }
]

const getPaths = (item: (typeof known)[number]) => {
  const env = process.env
  if (process.platform === 'win32')
    return [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].flatMap((root) =>
      root ? item.win.map((path) => join(root, path)) : []
    )
  if (process.platform === 'darwin') return ['/Applications/' + item.mac + '.app/Contents/MacOS/' + item.mac]
  return item.linux.map((name) => '/usr/bin/' + name)
}

/** 系统登记的默认浏览器路径。macOS 上是 .app 目录，其他系统是可执行文件。 */
const isSamePath = (path: string, value: string) => {
  const [a, b] = [path, value].map((item) => item.replaceAll('\\', '/').replace(/\/$/, '').toLowerCase())
  return a === b || a!.startsWith(b + '/')
}

/** 已安装的浏览器，电脑的默认浏览器排在最前。 */
const listBrowsers = (defaultPath = ''): (Browser & { isDefault: boolean })[] =>
  known
    .flatMap((item) => {
      const path = getPaths(item).find((entry) => existsSync(entry))
      return path
        ? { id: item.id, name: item.name, path, isDefault: !!defaultPath && isSamePath(path, defaultPath) }
        : []
    })
    .toSorted((a, b) => Number(b.isDefault) - Number(a.isDefault))

/** WAVELOCK_BROWSER 可指定其他 Chromium 内核浏览器的可执行文件。 */
const getCustomPath = () => process.env.WAVELOCK_BROWSER

const findBrowser = (
  channel: Channel,
  defaultPath?: string
): { id: BrowserId | 'custom'; name: string; path: string } => {
  const isAny = channel === 'auto' || channel === 'external'
  const custom = getCustomPath()
  if (custom && isAny) {
    if (!existsSync(custom)) throw problem('NO_BROWSER', 'WAVELOCK_BROWSER 指向的浏览器不存在。')
    return { id: 'custom', name: basename(custom, '.exe'), path: custom }
  }
  const found = listBrowsers(defaultPath).find((item) => isAny || item.id === channel)
  if (!found)
    throw problem(
      'NO_BROWSER',
      isAny
        ? '没有找到可用的浏览器，请安装 Chrome 或 Edge。'
        : '未找到 ' + known.find((item) => item.id === channel)!.name + '。'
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
export { findBrowser, getCustomPath, launchBrowser, listBrowsers }
