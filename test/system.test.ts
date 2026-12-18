/** 使用专门编译的文件版系统设置接口，验证切换、冲突与进程退出。绝不改动真实系统代理。 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile, unlink, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { runInNewContext } from 'node:vm'
import { beforeAll, afterAll, describe, it, expect, onTestFinished, vi } from 'vitest'
import { createCapture } from '@/main/module/capture'
import { createPac, openProxy } from '@/main/module/proxy'
import { createSystemProxy } from '@/main/module/system'
import { parseSettings } from '@/main/module/system/guard'
import type { Rule } from '@/module/rule'
import { buildSystemProxy } from '../script/build-system'

const rule = (site: string): Rule => ({
  id: randomUUID(),
  isEnabled: true,
  site,
  method: '*',
  path: '/*',
  action: { kind: 'host', address: '192.0.2.2', via: '127.0.0.1:9120' }
})
const encode = (text: string) => Buffer.from(text).toString('base64')
const find = (script: string) => {
  const lookup = runInNewContext(script + '\nFindProxyForURL', {
    shExpMatch: (host: string, pattern: string) =>
      new RegExp('^' + pattern.replaceAll('.', '\\.').replaceAll('*', '.*') + '$').test(host)
  }) as (url: string, host: string) => string
  return (host: string, protocol = 'https') => lookup(protocol + '://' + host + '/', host)
}
describe('系统分流脚本', () => {
  it('仅当前启用的规则域名走本机，其他主机保留 Windows 手动代理与例外', () => {
    const manual = parseSettings(
      'READY 3 ' + encode('127.0.0.1:9911') + ' ' + encode('<local>;10.*;127.*;*.local;localhost'),
      8899
    )
    const script = createPac(
      8899,
      [
        rule('play.test'),
        rule('*.cdn.test'),
        { ...rule('old.test'), isEnabled: false },
        { ...rule('skip.test'), action: { kind: 'skip' } },
        rule('@demo')
      ],
      [],
      manual
    )
    const lookup = find(script)
    expect(script).not.toContain('192.0.2.2')
    expect(script).not.toContain('9120')
    for (const host of ['play.test', 'a.cdn.test'])
      for (const protocol of ['http', 'ws', 'https', 'wss'])
        expect(lookup(host, protocol)).toBe('PROXY 127.0.0.1:8899; PROXY 127.0.0.1:9911')
    for (const host of [
      'old.test',
      'skip.test',
      'unrelated.test',
      'other.play.test',
      'two.one.cdn.test',
      'example.org'
    ])
      expect(lookup(host)).toBe('PROXY 127.0.0.1:9911')
    for (const host of ['localhost', '127.0.0.1', 'computer', '10.1.2.3', 'app.local'])
      expect(lookup(host)).toBe('DIRECT')
    expect(find(createPac(8899, []))('unrelated.test')).toBe('DIRECT')
  })
  it('拒绝已有 PAC、策略锁、复杂代理或无法保留的例外，避免泄漏与递归', () => {
    for (const input of [
      'EXISTING_PAC',
      'MANAGED',
      'UNSUPPORTED',
      'READY 3 - -',
      'READY 7 - -',
      ...[
        'http=127.0.0.1:8100;https=localhost:9230',
        'socks://127.0.0.1:7000',
        'a@proxy.test:8888',
        '127.0.0.1:8899'
      ].map((value) => 'READY 3 ' + encode(value) + ' -'),
      'READY 3 ' + encode('127.0.0.1:7999') + ' ' + encode('http://*.example.test')
    ])
      expect(() => parseSettings(input, 8899)).toThrow()
    expect(parseSettings('READY 9 - -', 8899)).toBeUndefined()
  })
})

describe.runIf(process.platform === 'win32')('系统代理开关与退出恢复', () => {
  let temp: string
  let fake: string
  const previous =
    '3\nhttp://disabled.example.test/original.pac\n127.0.0.1:9922\n<local>;localhost;127.*;192.168.*'
  beforeAll(async () => {
    temp = await mkdtemp(join(tmpdir(), 'wavelock-system-'))
    fake = buildSystemProxy(temp, resolve('test/fixtures/WinInet.cs'))
  })
  afterAll(async () => {
    if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const create = async (initial = previous) => {
    const directory = await mkdtemp(join(temp, 'case-'))
    const executable = join(directory, 'Fake.exe')
    const file = join(directory, 'test-settings.txt')
    const backup = join(directory, 'system-proxy-v1.dat')
    await copyFile(fake, executable)
    await writeFile(file, initial)
    const rules = [rule('work.test')]
    const notify = vi.fn()
    const getRules = () => rules
    const system = createSystemProxy({ executable, directory, getRules, notify })
    const proxy = await openProxy({
      port: 0,
      getRules,
      isRecordingAll: () => false,
      capture: createCapture(vi.fn()),
      getSystemPac: system.getPac
    })
    const state = () => readFile(file, 'utf8')
    const address = async () => (await state()).split('\n')[1]
    onTestFinished(() => {
      system.dispose()
      proxy.close()
    })
    return { system, proxy, rules, notify, file, directory, backup, executable, state, address }
  }

  it('读取 PAC 前完成准备，域名变化刷新脚本，关闭只移除自己的地址', async () => {
    const { system, proxy, rules, backup, state, address } = await create()
    expect(system.state).toBeNull()
    await system.enable(proxy.port)
    expect(system.state).toBe('manual')
    const url = await address()
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/system\/[a-f0-9]{32}\/1\.pac$/)
    const request = await fetch(url)
    expect(request.headers.get('content-type')).toBe('application/x-ns-proxy-autoconfig')
    const pac = await request.text()
    expect(find(pac)('work.test')).toContain(':' + proxy.port)
    expect(find(pac)('other.test')).toBe('PROXY 127.0.0.1:9922')
    expect((await fetch(url, { headers: { origin: 'https://unknown.test' } })).status).toBe(400)
    expect((await fetch(url.replace(/system\/[^/]+/, 'system/bad'))).status).toBe(400)
    expect(await (await fetch(new URL('/proxy.pac', url))).text()).not.toContain('9922')
    expect((await readFile(backup)).includes('original.pac')).toBe(false)
    rules[0].action = { kind: 'observe' }
    await system.refresh()
    expect(await address()).toBe(url)
    rules.splice(0, 1, rule('new.test'))
    await system.refresh()
    expect(await address()).toBe(url.replace('/1.pac', '/2.pac'))
    const next = find(await (await fetch(await address())).text())
    expect(next('work.test')).toBe('PROXY 127.0.0.1:9922')
    expect(next('new.test')).toContain(':' + proxy.port)
    await system.disable()
    expect(await state()).toBe(previous)
    expect(existsSync(backup)).toBe(false)
    expect((await fetch(url)).status).toBe(400)
  })
  it('用户或其他应用替换配置时主动退出，不覆盖后来的 PAC', async () => {
    const { system, proxy, rules, file, notify, state } = await create()
    await system.enable(proxy.port)
    const later = '5\nhttp://new-proxy.test/custom.pac\n\n'
    await writeFile(file, later)
    rules.push(rule('other.test'))
    await system.refresh()
    expect(system.state).toBeNull()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('其他程序'))
    expect(await state()).toBe(later)
  })
  it('遇到已有脚本或受管设置时退出，不写入任何新地址', async () => {
    for (const text of ['5\nhttp://pac.test/1\n\n', previous]) {
      const { system, proxy, backup, state, directory } = await create(text)
      if (text === previous) await writeFile(join(directory, 'managed'), '')
      await expect(system.enable(proxy.port)).rejects.toThrow(/组织管理|自动配置脚本/)
      expect(await state()).toBe(text)
      expect(existsSync(backup)).toBe(false)
    }
  })
  it('守护管道断开时恢复原来的自动检测设置', async () => {
    const original = '9\n\n\n'
    const { system, proxy, state, backup } = await create(original)
    await system.enable(proxy.port)
    expect(system.state).toBe('direct')
    system.dispose()
    await vi.waitFor(
      async () => {
        expect(await state()).toBe(original)
        expect(existsSync(backup)).toBe(false)
      },
      { timeout: 4000 }
    )
  })
  it('停止失败时保留服务与恢复数据，可重试', async () => {
    const { system, proxy, state, backup, directory } = await create()
    const lock = join(directory, 'locked')
    await system.enable(proxy.port)
    await writeFile(lock, '')
    await expect(system.disable()).rejects.toThrow('恢复原代理')
    expect(system.state).toBe('manual')
    expect(existsSync(backup)).toBe(true)
    await unlink(lock)
    await system.disable()
    expect(await state()).toBe(previous)
  })
  it('在设置刚写入时失败，回滚并保持关闭', async () => {
    const { system, proxy, directory, state } = await create()
    await writeFile(join(directory, 'interrupt'), '')
    await expect(system.enable(proxy.port)).rejects.toThrow()
    expect(system.state).toBeNull()
    expect(await state()).toBe(previous)
  })
  it('守护进程也被强制终止时，按备份恢复上次持有的地址', async () => {
    const { system, proxy, executable, directory, state, backup } = await create()
    const job = spawn(executable, ['watch', directory], { windowsHide: true })
    const stream = createInterface({ input: job.stdout })[Symbol.asyncIterator]()
    expect((await stream.next()).value).toMatch(/^READY/)
    job.stdin.write('start ' + proxy.port + ' ' + 'c'.repeat(32) + '\n')
    expect((await stream.next()).value).toBe('ACTIVE')
    const exit = once(job, 'exit')
    job.kill()
    await exit
    expect(existsSync(backup)).toBe(true)
    expect(await system.restore()).toBe('RESTORED')
    expect(await state()).toBe(previous)
    expect(existsSync(backup)).toBe(false)
  })
})
