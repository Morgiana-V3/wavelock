/** 用内存里的网络服务模拟 macOS 系统设置，验证代理接管、冲突和恢复。绝不改动真实系统代理。 */
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { parseSettings } from '@/main/module/system/guard'
import { createMacGuard, parseListeners, parseProxy, type Run } from '@/main/module/system/mac'

const clash = `<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : 192.168.0.0/16
    2 : 172.16.0.0/12
    3 : *.local
    4 : fe80::/10
  }
  ExcludeSimpleHostnames : 1
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7890
  SOCKSProxy : 127.0.0.1
}`
const start = 'start 8899 ' + 'a'.repeat(32)
const own = 'http://127.0.0.1:8899/system/' + 'a'.repeat(32) + '/'

const create = async (manual = '') => {
  const directory = await mkdtemp(join(tmpdir(), 'wavelock-mac-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const services = new Map([
    ['Wi-Fi', { url: '', isOn: false }],
    ['USB 10/100 LAN', { url: 'http://old.test/a.pac', isOn: false }]
  ])
  const system = { manual, isOffline: false, isLocked: false }
  const run: Run = async (command, ...args) => {
    if (command === 'scutil') {
      if (system.isOffline) return '<dictionary> {\n}'
      const { url, isOn } = services.get('Wi-Fi')!
      const pac = isOn ? `  ProxyAutoConfigEnable : 1\n  ProxyAutoConfigURLString : ${url}\n` : ''
      return (system.manual || '<dictionary> {\n  FTPPassive : 1\n}').replace(/}$/, pac + '}')
    }
    const [action, name, value] = args
    if (action === '-listallnetworkservices')
      return [
        'An asterisk (*) denotes that a network service is disabled.',
        ...services.keys(),
        '*旧网卡',
        ''
      ].join('\n')
    const service = services.get(name)!
    if (action === '-getautoproxyurl')
      return `URL: ${service.url || '(null)'}\nEnabled: ${service.isOn ? 'Yes' : 'No'}\n`
    // 没有权限时 networksetup 只输出提示，仍然正常结束。
    if (system.isLocked) return '** Error: Command requires admin privileges.'
    if (action === '-setautoproxyurl') Object.assign(service, { url: value, isOn: true })
    if (action === '-setautoproxystate') service.isOn = value === 'on'
    return ''
  }
  const backup = join(directory, 'system-proxy-v1.dat')
  /** 逐条执行命令，每条之前可以改动系统设置。命令用完相当于主程序退出。 */
  const talk = async (...commands: (string | (() => void))[]) => {
    const output: string[] = []
    const lines = (async function* () {
      for (const command of commands) {
        if (typeof command === 'string') yield command
        else command()
      }
    })()
    await createMacGuard(run, directory).listen(lines, (line) => output.push(line))
    return output
  }
  return { services, system, run, directory, backup, talk }
}

describe('macOS 系统代理', () => {
  it('读取已有的手动代理，网段例外换成 PAC 能匹配的写法', () => {
    const proxy = parseProxy(clash)
    expect(proxy).toMatchObject({ server: '127.0.0.1:7890', isMixed: false, pac: '', isEmpty: false })
    expect(proxy.bypass).toEqual(
      expect.arrayContaining(['127.0.0.1', '192.168.*', '172.16.*', '172.31.*', '*.local', '<local>'])
    )
    expect(proxy.bypass).not.toContain('172.32.*')
    expect(parseProxy(clash.replace('HTTPSPort : 7890', 'HTTPSPort : 7891')).isMixed).toBe(true)
  })

  it('接管全部网络服务，刷新地址，停止后恢复原状', async () => {
    const { services, backup, talk } = await create(clash)
    const output = await talk(
      start,
      () => {
        for (const service of services.values()) expect(service).toEqual({ url: own + '1.pac', isOn: true })
        expect(existsSync(backup)).toBe(true)
      },
      'check',
      'refresh 2',
      () => expect(services.get('Wi-Fi')!.url).toBe(own + '2.pac'),
      'stop'
    )
    expect(parseSettings(output[0], 8899)).toMatchObject({ server: '127.0.0.1:7890' })
    expect(output.slice(1)).toEqual(['ACTIVE', 'ACTIVE', 'ACTIVE', 'RESTORED'])
    expect(services.get('Wi-Fi')!.isOn).toBe(false)
    expect(services.get('USB 10/100 LAN')).toEqual({ url: 'http://old.test/a.pac', isOn: false })
    expect(existsSync(backup)).toBe(false)
  })

  it('主程序意外退出时恢复，断网期间不误判成被其他程序修改', async () => {
    const { services, system, backup, talk } = await create()
    expect(await talk(start, () => (system.isOffline = true), 'check')).toEqual([
      'READY 1 - -',
      'ACTIVE',
      'ACTIVE'
    ])
    expect([...services.values()].some((service) => service.isOn)).toBe(false)
    expect(existsSync(backup)).toBe(false)
  })

  it('其他程序改动后停止接管，不覆盖后来的设置', async () => {
    const { services, talk } = await create()
    const later = { url: 'http://new.test/b.pac', isOn: true }
    const output = await talk(start, () => services.set('Wi-Fi', { ...later }), 'check')
    expect(output.at(-1)).toBe('CHANGED')
    expect(services.get('Wi-Fi')).toEqual(later)
    expect(services.get('USB 10/100 LAN')!.isOn).toBe(false)
  })

  it('守护进程也被强制终止时，下次启动按备份恢复', async () => {
    const { services, run, directory, backup } = await create()
    let release = () => {}
    const waiting = new Promise<void>((resolve) => (release = resolve))
    const lines = (async function* () {
      yield start
      await waiting
    })()
    let isActive = () => {}
    const active = new Promise<void>((resolve) => (isActive = resolve))
    const job = createMacGuard(run, directory).listen(lines, (line) => line === 'ACTIVE' && isActive())
    await active
    expect(await createMacGuard(run, directory).recover()).toBe('RESTORED')
    expect(services.get('Wi-Fi')!.isOn).toBe(false)
    expect(existsSync(backup)).toBe(false)
    release()
    await job.catch(() => undefined)
  })

  it('已有 PAC、只设 SOCKS 或没有权限时不接管', async () => {
    const pac = await create()
    pac.services.set('Wi-Fi', { url: 'http://pac.test/', isOn: true })
    expect(await pac.talk(start)).toEqual(['EXISTING_PAC'])
    const socks = await create(
      '<dictionary> {\n  SOCKSEnable : 1\n  SOCKSPort : 1080\n  SOCKSProxy : 127.0.0.1\n}'
    )
    expect(await socks.talk(start)).toEqual(['UNSUPPORTED'])
    const locked = await create()
    locked.system.isLocked = true
    expect((await locked.talk(start)).at(-1)).toBe('CHANGED')
    expect(existsSync(locked.backup)).toBe(false)
  })

  it('监听列表与 Windows 守护程序的格式一致', () => {
    const stdout =
      'p12\nf3\ntIPv4\nn*:8080\nf4\ntIPv6\nn*:5173\nf5\ntIPv6\nn[::1]:3000\nf6\ntIPv4\nn192.168.1.2:9000\n'
    expect(parseListeners(stdout)).toEqual(['4:8080', 'dual:5173', '6:3000'])
  })
})
