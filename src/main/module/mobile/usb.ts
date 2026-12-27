/** 通过本机 ADB 实现 Android USB 真机代理调试、电脑代理同步、端口直通与调试证书推送。 */
import { execFile } from 'node:child_process'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { problem } from '@/main/lib/result'
import type { ManualRoute } from '@/main/module/proxy'
import { parseEndpoint } from '@/module/rule'
import { quoteShell } from './shell'

const execFileAsync = promisify(execFile)

type UsbDeviceState = 'device' | 'unauthorized' | 'offline' | 'other'

type UsbDevice = {
  serial: string
  state: UsbDeviceState
  model: string
}

type UsbActive = {
  serial: string
  model: string
  proxyPort: number
  phoneProxyPort: number
  forwardedPorts: number[]
  upstreamProxy: string | null
}

/** pkill 会匹配完整命令行，方括号让执行清理的命令不匹配自己。 */
const stopGuard = "pkill -f 'wavelock-guar[d]'"

/**
 * 在手机上留一个小程序，每 5 秒检查 WAVELOCK 是否还能访问。
 * 拔线或 WAVELOCK 异常退出后电脑已无法还原设置，由它在约 20 秒内关闭代理，避免手机断网。
 */
const guardScript = (port: number) =>
  [
    'n=0',
    'while sleep 5; do',
    `[ "$(settings get global http_proxy)" = "127.0.0.1:${port}" ] || exit`,
    `if (printf "GET / HTTP/1.0\\r\\n\\r\\n"; sleep 1) | nc -w 3 127.0.0.1 ${port} 2>/dev/null | grep -q WAVELOCK; then n=0; else n=$((n+1)); fi`,
    'if [ $n -ge 3 ]; then settings put global http_proxy :0; exit; fi',
    'done'
  ].join('\n')
const startGuard = (port: number) =>
  `setsid sh -c ${quoteShell(guardScript(port))} wavelock-guard >/dev/null 2>&1 </dev/null &`

type UsbStatus = {
  adbAvailable: boolean
  adbPath: string | null
  pcProxy: string | null
  devices: UsbDevice[]
  active: UsbActive | null
}

const serialPattern = /^[A-Za-z0-9._:-]{1,128}$/
const INTERNET_SETTINGS_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'

/** 解析 `adb devices -l` 输出，提取序列号、状态与可读机型名。 */
const parseAdbDevices = (stdout: string): UsbDevice[] => {
  const devices: UsbDevice[] = []
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) continue
    const parts = line.split(/\s+/)
    const serial = parts[0]
    const rawState = parts[1]
    if (!serial || !rawState || !serialPattern.test(serial)) continue
    const state: UsbDeviceState =
      rawState === 'device' || rawState === 'unauthorized' || rawState === 'offline' ? rawState : 'other'
    const modelToken = parts.find((item) => item.startsWith('model:'))
    const productToken = parts.find((item) => item.startsWith('product:'))
    const model = (modelToken?.slice(6) || productToken?.slice(8) || serial).replaceAll('_', ' ')
    devices.push({ serial, state, model })
  }
  return devices
}

/** 解析 Windows `reg query` 的 Internet Settings 输出，提取手动代理地址和例外列表。 */
const parseWindowsProxyRegistry = (stdout: string, excludePort?: number): ManualRoute | undefined => {
  const values = new Map<string, string>()
  for (const raw of stdout.split(/\r?\n/)) {
    const match = /^\s*(ProxyEnable|ProxyServer|ProxyOverride)\s+REG_(?:DWORD|SZ)\s+(.*)$/i.exec(raw)
    if (match) values.set(match[1].toLowerCase(), match[2].trim())
  }
  const enabled = values.get('proxyenable')
  if (!enabled || (enabled !== '0x1' && enabled !== '1')) return undefined
  const rawServer = values.get('proxyserver')?.trim()
  if (!rawServer) return undefined
  let target = rawServer
  if (rawServer.includes('=')) {
    const entries = rawServer.split(';').map((item) => item.trim())
    const httpEntry = entries.find((item) => /^https?=/i.test(item)) ?? entries[0]
    target = httpEntry ? httpEntry.slice(httpEntry.indexOf('=') + 1).trim() : ''
  }
  target = target.replace(/^https?:\/\//i, '').trim()
  const parsed = parseEndpoint(target)
  if (!parsed?.port) return undefined
  const host = parsed.hostname.toLowerCase()
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]'
  if (isLoopback && excludePort && parsed.port === excludePort) return undefined
  const server = (isLoopback ? '127.0.0.1' : host) + ':' + parsed.port
  const bypass = (values.get('proxyoverride') ?? '')
    .toLowerCase()
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean)
  return { server, bypass }
}

const readWindowsProxy = async (excludePort?: number): Promise<ManualRoute | undefined> => {
  if (process.platform !== 'win32') return undefined
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', INTERNET_SETTINGS_KEY], {
      timeout: 3000,
      windowsHide: true
    })
    return parseWindowsProxyRegistry(stdout, excludePort)
  } catch {
    return undefined
  }
}

const exists = async (file: string) => {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

const candidatePaths = () => {
  const list: string[] = []
  if (process.env.WAVELOCK_ADB) list.push(process.env.WAVELOCK_ADB)
  if (process.env.LOCALAPPDATA) {
    list.push(join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'adb.exe'))
    list.push(
      join(
        process.env.LOCALAPPDATA,
        'Microsoft',
        'WinGet',
        'Packages',
        'Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe',
        'platform-tools',
        'adb.exe'
      )
    )
    list.push(join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe'))
  }
  if (process.env.USERPROFILE) {
    list.push(
      join(process.env.USERPROFILE, 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools', 'adb.exe')
    )
  }
  list.push('C:\\Android\\platform-tools\\adb.exe', 'C:\\platform-tools\\adb.exe')
  return [...new Set(list)]
}

type UsbOptions = {
  onChange: () => void
  getSystemManual: () => ManualRoute | undefined
  getProxyPort: () => number
  /** 手机专用的本机入口，未提供时使用代理端口 */
  openEntry?: () => Promise<number | undefined>
}

const createUsbMobile = ({ onChange, getSystemManual, getProxyPort, openEntry }: UsbOptions) => {
  let customAdbPath: string | null = null
  let active: UsbActive | null = null
  /** 电脑自己使用的上游代理，未命中规则的手机请求由 WAVELOCK 转交给它。 */
  let activeUpstream: ManualRoute | undefined
  const marketNames = new Map<string, string>()
  /** 接入和断开逐个执行，自动接入与手动操作不会交错修改手机设置。 */
  let last: Promise<unknown> = Promise.resolve()
  let pending = 0
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    pending++
    const result = last.then(task).finally(() => pending--)
    last = result.catch(() => undefined)
    return result
  }

  const resolveMarketName = async (adb: string, device: UsbDevice): Promise<UsbDevice> => {
    if (device.state !== 'device') return device
    const cached = marketNames.get(device.serial)
    if (cached) return { ...device, model: cached }
    const name = await runAdb(adb, ['-s', device.serial, 'shell', 'getprop', 'ro.product.marketname'], 3000)
      .then((res) => res.stdout.trim())
      .catch(() => '')
    const readable = name || device.model
    marketNames.set(device.serial, readable)
    return { ...device, model: readable }
  }

  /** 建立 USB 反向端口映射；如果手机端同端口号已被占用，自动使用 tcp:0 分配空闲端口避免冲突。 */
  const reversePort = async (
    adb: string,
    serial: string,
    pcPort: number,
    phonePort = pcPort
  ): Promise<number> => {
    try {
      await runAdb(adb, ['-s', serial, 'reverse', 'tcp:' + phonePort, 'tcp:' + pcPort])
      return phonePort
    } catch {
      const { stdout } = await runAdb(adb, ['-s', serial, 'reverse', 'tcp:0', 'tcp:' + pcPort])
      const allocated = Number(stdout.trim())
      if (!Number.isInteger(allocated) || allocated < 1024 || allocated > 65535) {
        throw problem('ADB_FAILED', '无法为本机端口 ' + pcPort + ' 建立手机端 USB 映射。')
      }
      return allocated
    }
  }

  const detectPcProxy = async (): Promise<ManualRoute | undefined> => {
    const fromSystem = getSystemManual()
    if (fromSystem) return fromSystem
    return readWindowsProxy(getProxyPort())
  }

  const findAdb = async (): Promise<string | null> => {
    if (customAdbPath) {
      if (await exists(customAdbPath)) return customAdbPath
      customAdbPath = null
    }
    try {
      await execFileAsync('adb', ['version'], { timeout: 4000, windowsHide: true })
      return 'adb'
    } catch {
      // PATH 中未找到 adb，继续检查常见 Android SDK 目录
    }
    for (const candidate of candidatePaths()) {
      if (await exists(candidate)) return candidate
    }
    return null
  }

  const runAdb = async (adb: string, args: string[], timeout = 12_000) => {
    try {
      const { stdout, stderr } = await execFileAsync(adb, args, { timeout, windowsHide: true })
      return { stdout: stdout.trim(), stderr: stderr.trim() }
    } catch (error) {
      const detail =
        error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string'
          ? error.stderr.trim()
          : error instanceof Error
            ? error.message
            : 'ADB 执行失败'
      throw problem('ADB_FAILED', detail || 'ADB 命令执行失败，请检查 USB 连接。')
    }
  }

  const requireAdb = async () => {
    const adb = await findAdb()
    if (!adb) {
      throw problem(
        'ADB_MISSING',
        '未检测到 ADB（Android 调试桥）。请先安装 Android Platform Tools（例如运行 winget install Google.PlatformTools），或手动指定 adb.exe 路径。'
      )
    }
    return adb
  }

  const requireDevice = async (adb: string, serial: string) => {
    if (!serialPattern.test(serial)) throw problem('INVALID_DEVICE', '设备序列号无效。')
    const { stdout } = await runAdb(adb, ['devices', '-l'])
    const devices = parseAdbDevices(stdout)
    const found = devices.find((item) => item.serial === serial)
    if (!found) throw problem('DEVICE_NOT_FOUND', '未检测到该 USB 设备，请重新插拔数据线后刷新。')
    if (found.state === 'unauthorized') {
      throw problem('DEVICE_UNAUTHORIZED', '手机尚未授权 USB 调试，请在手机屏幕点击「允许」后重试。')
    }
    if (found.state !== 'device') {
      throw problem('DEVICE_OFFLINE', '设备当前离线，请重新插拔 USB 数据线。')
    }
    return found
  }

  const setAdbPath = async (filePath?: string) => {
    if (!filePath) {
      customAdbPath = null
      return status()
    }
    if (!(await exists(filePath))) throw problem('ADB_MISSING', '指定的 adb.exe 不存在。')
    await runAdb(filePath, ['version'], 4000)
    customAdbPath = filePath
    return status()
  }

  /** 手机已经拔出，电脑无法再还原设置，由手机上的断网保护处理。 */
  const markLost = () => {
    if (!active) return
    active = null
    activeUpstream = undefined
    onChange()
  }

  const status = async (): Promise<UsbStatus> => {
    const [adb, pc] = await Promise.all([findAdb(), detectPcProxy()])
    const pcProxy = pc?.server ?? null
    if (!adb) {
      return { adbAvailable: false, adbPath: null, pcProxy, devices: [], active: null }
    }
    try {
      let { stdout } = await runAdb(adb, ['devices', '-l'], 12_000)
      let parsed = parseAdbDevices(stdout)
      // ADB 守护进程刚启动时手机会短暂处于 authorizing，稍等后重试一次即可拿到就绪状态
      if (!parsed.length || parsed.some((d) => d.state === 'other')) {
        await new Promise((r) => setTimeout(r, 1200))
        stdout = (await runAdb(adb, ['devices', '-l'], 12_000)).stdout
        parsed = parseAdbDevices(stdout)
      }
      const devices = await Promise.all(parsed.map((d) => resolveMarketName(adb, d)))
      if (active && !devices.some((d) => d.serial === active?.serial && d.state === 'device')) markLost()
      return { adbAvailable: true, adbPath: adb, pcProxy, devices, active }
    } catch {
      return { adbAvailable: true, adbPath: adb, pcProxy, devices: [], active }
    }
  }

  const clearPhoneProxy = async (adb: string, session: UsbActive) => {
    await runAdb(adb, ['-s', session.serial, 'shell', stopGuard], 6000).catch(() => undefined)
    await runAdb(
      adb,
      ['-s', session.serial, 'shell', 'settings', 'put', 'global', 'http_proxy', ':0'],
      6000
    ).catch(() => undefined)
    await runAdb(
      adb,
      ['-s', session.serial, 'shell', 'settings', 'delete', 'global', 'global_proxy_pac_url'],
      6000
    ).catch(() => undefined)
    const ports = new Set([session.phoneProxyPort, ...session.forwardedPorts])
    for (const port of ports) {
      await runAdb(adb, ['-s', session.serial, 'reverse', '--remove', 'tcp:' + port], 4000).catch(
        () => undefined
      )
    }
  }

  const connect = async (input: {
    serial: string
    proxyPort: number
    extraPorts?: number[]
    syncPcProxy?: boolean
    isWanted?: () => boolean
  }) => {
    if (input.isWanted && !input.isWanted()) return status()
    const adb = await requireAdb()
    const device = await resolveMarketName(adb, await requireDevice(adb, input.serial))
    if (active) {
      await clearPhoneProxy(adb, active)
      active = null
      activeUpstream = undefined
    }

    const pcManual = input.syncPcProxy !== false ? await detectPcProxy() : undefined
    const extra = [
      ...new Set((input.extraPorts ?? []).filter((p) => p >= 1024 && p <= 65535 && p !== input.proxyPort))
    ]

    const entryPort = (await openEntry?.()) ?? input.proxyPort
    const phoneProxyPort = await reversePort(adb, device.serial, entryPort, input.proxyPort)
    const forwardedPhonePorts: number[] = []
    for (const port of extra) {
      forwardedPhonePorts.push(await reversePort(adb, device.serial, port))
    }

    activeUpstream = pcManual
    // Android 只在开机时读取全局 PAC，运行中设置不会生效，因此统一使用立即生效的直接代理。
    const address = '127.0.0.1:' + phoneProxyPort
    const shell = ['-s', device.serial, 'shell']
    await runAdb(adb, [...shell, 'settings delete global global_proxy_pac_url']).catch(() => undefined)
    await runAdb(adb, [...shell, stopGuard]).catch(() => undefined)
    await runAdb(adb, [...shell, 'settings put global http_proxy ' + address])
    await runAdb(adb, [...shell, startGuard(phoneProxyPort)]).catch(() => undefined)
    active = {
      serial: device.serial,
      model: device.model,
      proxyPort: input.proxyPort,
      phoneProxyPort,
      forwardedPorts: forwardedPhonePorts,
      upstreamProxy: pcManual?.server ?? null
    }
    onChange()
    return status()
  }

  const disconnect = async () => {
    const current = active
    active = null
    activeUpstream = undefined
    onChange()
    if (current) {
      const adb = await findAdb()
      if (adb) await clearPhoneProxy(adb, current)
    }
    return status()
  }

  /** 将 WAVELOCK 调试根证书推送到手机 Download 目录，并尝试直接拉起系统证书安装页。 */
  const pushCertificate = async (serial: string, cert: Buffer | string) => {
    const adb = await requireAdb()
    const device = await requireDevice(adb, serial)
    const dir = await mkdtemp(join(tmpdir(), 'wavelock-usb-cert-'))
    const localFile = join(dir, 'wavelock-ca.crt')
    const remoteFile = '/sdcard/Download/wavelock-ca.crt'
    try {
      await writeFile(localFile, cert)
      await runAdb(adb, ['-s', device.serial, 'push', localFile, remoteFile])
      let launched = false
      try {
        await runAdb(
          adb,
          [
            '-s',
            device.serial,
            'shell',
            'am',
            'start',
            '-a',
            'android.credentials.INSTALL',
            '-t',
            'application/x-x509-ca-cert',
            '-d',
            'file://' + remoteFile
          ],
          6000
        )
        launched = true
      } catch {
        // 部分国产 ROM 限制 file:// Intent，退回打开系统安全设置页
        await runAdb(
          adb,
          ['-s', device.serial, 'shell', 'am', 'start', '-a', 'android.settings.SECURITY_SETTINGS'],
          6000
        ).catch(() => undefined)
      }
      return {
        remotePath: remoteFile,
        launched,
        message: launched
          ? '证书已推送到手机，请在手机上按提示完成安装。'
          : '证书已推送到手机 /sdcard/Download/wavelock-ca.crt。请在手机「设置 → 安全 → 加密与凭据 → 安装 CA 证书」中选择该文件。'
      }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  const cleanup = async () => {
    const current = active
    if (!current) return
    active = null
    activeUpstream = undefined
    const adb = await findAdb()
    if (adb) await clearPhoneProxy(adb, current)
  }

  return {
    status,
    setAdbPath,
    requireAdb,
    runAdb: async (args: string[]) => (await runAdb(await requireAdb(), args, 6000)).stdout,
    findAdb,
    connect: (input: Parameters<typeof connect>[0]) => exclusive(() => connect(input)),
    disconnect: () => exclusive(disconnect),
    markLost,
    pushCertificate,
    cleanup: () => exclusive(cleanup),
    /** 已接入，或正在接入、断开 */
    get isInUse() {
      return Boolean(active) || pending > 0
    },
    get upstream() {
      return activeUpstream
    },
    get active() {
      return active
    }
  }
}

export type { UsbDevice, UsbDeviceState, UsbActive, UsbStatus }
export {
  serialPattern,
  createUsbMobile,
  parseAdbDevices,
  parseWindowsProxyRegistry,
  readWindowsProxy,
  guardScript
}
