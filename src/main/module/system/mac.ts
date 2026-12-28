/** macOS 的系统代理读取与临时接管。命令格式与 Windows 守护程序一致，退出或管道断开时恢复原设置。 */
import { existsSync } from 'node:fs'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

/** 执行系统命令并返回输出，测试时替换成模拟的系统设置。 */
type Run = (command: 'networksetup' | 'scutil' | 'lsof', ...args: string[]) => Promise<string>
type Service = { name: string; url: string; isOn: boolean }

const ownPath = /^http:\/\/127\.0\.0\.1:\d{1,5}\/system\/[0-9a-f]{32}\/$/
const backupSchema = z.object({
  prefix: z.string().regex(ownPath),
  services: z.array(z.object({ name: z.string(), url: z.string(), isOn: z.boolean() })).max(200)
})

/** 例外里的 IPv4 网段换成 PAC 能匹配的通配符，例如 172.16.0.0/12 展开成 16 条。 */
const expandRange = (value: string) => {
  const match = /^(\d{1,3}(?:\.\d{1,3}){0,3})\/(\d{1,2})$/.exec(value)
  if (!match) return [value]
  const bits = Number(match[2])
  const parts = match[1].split('.').map(Number)
  while (parts.length < 4) parts.push(0)
  if (bits < 1 || bits > 32 || parts.some((part) => part > 255)) return [value]
  const size = Math.ceil(bits / 8)
  const span = 2 ** (size * 8 - bits)
  const start = Math.floor(parts[size - 1] / span) * span
  return Array.from({ length: span }, (_, index) => {
    const head = [...parts.slice(0, size - 1), start + index].join('.')
    return size === 4 ? head : head + '.*'
  })
}

/** 解析 `scutil --proxy`，得到当前网络实际生效的代理。 */
const parseProxy = (stdout: string) => {
  const fields = new Map<string, string>()
  const exceptions: string[] = []
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\w+) : (.*?)\s*$/.exec(line)
    if (!match) continue
    if (/^\d+$/.test(match[1])) exceptions.push(match[2].toLowerCase())
    else fields.set(match[1], match[2])
  }
  const isOn = (name: string) => fields.get(name + 'Enable') === '1'
  const address = (name: string) =>
    isOn(name) ? (fields.get(name + 'Proxy') ?? '') + ':' + (fields.get(name + 'Port') ?? '') : ''
  const http = address('HTTP')
  const https = address('HTTPS')
  const bypass = exceptions
    // 主机名带冒号的只有 IPv6 地址，PAC 的例外列表不支持，访问它们时照常经过原代理。
    .filter((item) => !item.includes(':'))
    .flatMap(expandRange)
  if (fields.get('ExcludeSimpleHostnames') === '1') bypass.push('<local>')
  return {
    server: https || http,
    bypass: [...new Set(bypass)],
    /** 只有一种协议走代理，或只设了 SOCKS 时，无法用单个 HTTP 代理保持原来的效果。 */
    isMixed: http !== https || (!http && isOn('SOCKS')),
    pac: isOn('ProxyAutoConfig') ? (fields.get('ProxyAutoConfigURLString') ?? '') : '',
    isDetecting: fields.get('ProxyAutoDiscoveryEnable') === '1',
    isEmpty: !fields.size
  }
}

const encode = (text: string) => (text ? Buffer.from(text).toString('base64') : '-')

const createMacGuard = (run: Run, directory: string) => {
  const path = join(directory, 'system-proxy-v1.dat')
  let prefix = ''
  let current = ''
  let previous: Service[] = []
  let manual = ''

  const readActive = async () => parseProxy(await run('scutil', '--proxy'))
  const readService = async (name: string): Promise<Service> => {
    const stdout = await run('networksetup', '-getautoproxyurl', name)
    const url = /^URL: (.*)$/m.exec(stdout)?.[1].trim() ?? ''
    return { name, url: url === '(null)' ? '' : url, isOn: /^Enabled: Yes/m.test(stdout) }
  }
  /** 已停用的网络服务以星号开头，不修改。首行是说明文字。 */
  const readServices = async () => {
    const lines = (await run('networksetup', '-listallnetworkservices')).split('\n').slice(1)
    const names = lines.map((line) => line.trim()).filter((line) => line && !line.startsWith('*'))
    return Promise.all(names.map(readService))
  }
  const manualKey = ({ server, bypass }: ReturnType<typeof parseProxy>) => JSON.stringify([server, bypass])

  /** 全部网络服务都设置，切换 Wi-Fi 和网线后仍然有效。断网时系统不返回生效设置，改为逐个核对。 */
  const stillOwns = async () => {
    const active = await readActive()
    if (!active.isEmpty) return active.pac === current && manualKey(active) === manual
    const services = await Promise.all(previous.map(({ name }) => readService(name)))
    return services.every((service) => service.isOn && service.url === current)
  }

  const restore = async () => {
    if (!prefix) return 'IDLE'
    let owned = 0
    const existing = new Set((await readServices()).map(({ name }) => name))
    for (const before of previous) {
      if (!existing.has(before.name)) continue
      const now = await readService(before.name)
      if (!now.isOn || !now.url.startsWith(prefix)) continue
      owned++
      // networksetup 不能清空地址，原来没有地址时只关闭开关。
      if (before.url) await run('networksetup', '-setautoproxyurl', before.name, before.url)
      await run('networksetup', '-setautoproxystate', before.name, before.isOn ? 'on' : 'off')
      const after = await readService(before.name)
      if (after.isOn !== before.isOn || (before.url && after.url !== before.url)) throw new Error('RESTORE')
    }
    await unlink(path)
    prefix = current = ''
    return owned ? 'RESTORED' : 'CHANGED'
  }

  const recover = async () => {
    if (!existsSync(path)) return 'IDLE'
    const saved = backupSchema.parse(JSON.parse(await readFile(path, 'utf8')))
    prefix = saved.prefix
    previous = saved.services
    return restore()
  }

  const prepare = async () => {
    const active = await readActive()
    if (active.pac) return 'EXISTING_PAC'
    if (active.isMixed || active.isDetecting) return 'UNSUPPORTED'
    previous = await readServices()
    if (previous.some((service) => service.isOn)) return 'EXISTING_PAC'
    manual = manualKey(active)
    const bypass = active.server ? active.bypass.join(';') : ''
    return `READY ${active.server ? 3 : 1} ${encode(active.server)} ${encode(bypass)}`
  }

  const apply = async (revision: string) => {
    current = prefix + revision + '.pac'
    for (const { name } of previous) await run('networksetup', '-setautoproxyurl', name, current)
    // 系统稍后才会合并新设置，短时间内重试几次。
    for (let count = 0; count < 10; count++) {
      if (await stillOwns()) return 'ACTIVE'
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    await restore()
    return 'CHANGED'
  }

  const execute = async (command: string) => {
    if (command === 'stop') return restore()
    if (!prefix) {
      const start = /^start (\d{4,5}) ([0-9a-f]{32})$/.exec(command)
      if (!start || Number(start[1]) < 1024 || Number(start[1]) > 65535) return 'INVALID'
      const next = `http://127.0.0.1:${start[1]}/system/${start[2]}/`
      // 先写入备份再修改系统，中途退出也能恢复。
      await writeFile(path, JSON.stringify({ prefix: next, services: previous }), { flag: 'wx', mode: 0o600 })
      prefix = next
      return apply('1')
    }
    if (!(await stillOwns())) {
      await restore()
      return 'CHANGED'
    }
    if (command === 'check') return 'ACTIVE'
    const refresh = /^refresh ([1-9]\d{0,9})$/.exec(command)
    return refresh ? apply(refresh[1]) : 'INVALID'
  }

  /** 逐行读取命令，返回时保证系统设置已恢复。 */
  const listen = async (lines: AsyncIterable<string>, write: (line: string) => void) => {
    const response = await prepare()
    write(response)
    if (!response.startsWith('READY ')) return
    try {
      for await (const line of lines) {
        let result: string
        try {
          result = await execute(line)
        } catch (error) {
          // 恢复暂时失败时保留进程，允许用户重试停止。
          if (line !== 'stop') throw error
          write('RESTORE_FAILED')
          continue
        }
        write(result)
        if (result !== 'ACTIVE') break
      }
    } finally {
      if (prefix) await restore()
    }
  }
  return { listen, recover }
}

/** 解析 `lsof -Ftn`，输出与 Windows 守护程序相同的监听列表。 */
const parseListeners = (stdout: string) => {
  const result = new Set<string>()
  let type = ''
  for (const line of stdout.split('\n')) {
    if (line.startsWith('t')) type = line.slice(1)
    if (!line.startsWith('n')) continue
    const match = /^n(.*):(\d+)$/.exec(line)
    if (!match) continue
    const [, host, port] = match
    if (type === 'IPv4' && (host === '*' || host === '127.0.0.1')) result.add('4:' + port)
    if (type === 'IPv6' && host === '*') result.add('dual:' + port)
    if (type === 'IPv6' && host === '[::1]') result.add('6:' + port)
  }
  return [...result]
}

export type { Run }
export { createMacGuard, parseListeners, parseProxy }
