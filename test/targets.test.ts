import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { buildSystemProxy } from '../script/build-system'
import { compile } from '@/main/module/engine/compile'
import { projectRows } from '@/main/module/rule/projection'
import { checkTargets } from '@/main/module/system/targets'
import type { Traffic } from '@/type/traffic'

const rows = (...lines: string[]) => projectRows(compile(lines.join('\n')).rows)

it.runIf(process.platform === 'win32')(
  '本机目标共享监听状态，端口关闭后刷新，不向开发服务发起连接',
  async () => {
    const folder = await mkdtemp(join(tmpdir(), 'wavelock-targets-'))
    onTestFinished(() => rm(folder, { recursive: true, force: true }))
    const helper = buildSystemProxy(folder, resolve('test/fixtures/WinInet.cs'))
    let connections = 0
    const server = createServer((socket) => {
      connections++
      socket.destroy()
    })
    onTestFinished(() => {
      if (server.listening) server.close()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('缺少端口')
    const { port } = address
    const target = '127.0.0.1:' + port
    const rules = rows(
      'site.test http://localhost:' + port + '/api',
      target + ' assets.test',
      'wss://app.test wss://' + target,
      'app.test ' + target + '/path enable://proxyHost',
      '* proxy://' + target,
      'v6.test http://[::1]:' + port,
      '* proxy://[::1]:' + port,
      '# off.test ' + target,
      'mock.test statusCode://200 resBody://(ok)'
    )
    const active = await checkTargets({ executable: helper }, rules, [], 0)
    expect(Object.keys(active)).toHaveLength(7)
    for (const rule of rules.slice(0, 6)) expect(active[rule.id]?.state).toBe('ready')
    expect(active[rules[5].id].tip).toContain(target + ' 正在监听，直连失败时自动切换')
    expect(active[rules[6].id].state).toBe('failed')
    expect(connections).toBe(0)
    server.close()
    await once(server, 'close')
    const stopped = await checkTargets({ executable: helper }, rules, [], 0)
    expect(stopped[rules[0].id].tip).toContain('端口未监听')
    expect(stopped[rules[0].id].state).toBe('failed')
  }
)

it('区分代理回环和无法读取监听状态', async () => {
  const rules = rows('app.test 127.0.0.1:8899', 'dev.test http://localhost:8080')
  const result = await checkTargets({ executable: 'missing-helper.exe' }, rules, [], 8899)
  expect(result[rules[0].id].tip).toContain('WAVELOCK 自身')
  expect(result[rules[1].id].state).toBe('unknown')
})

it('远端只参考最近的代理转发，忽略过期和未完成的记录，区分 HTTP 拒绝和网络失败', async () => {
  const rules = rows('site.test 192.0.2.1', 'app.test https://backend.test/api')
  const [first, second] = rules.map((rule) => rule.id)
  const request: Traffic = {
    id: 'test',
    source: 'proxy',
    ruleId: first,
    method: 'GET',
    url: 'https://site.test/',
    resource: 'api',
    startedAt: Date.now(),
    status: 401,
    durationMs: 1,
    sizeBytes: 0
  }
  const check = (...requests: Traffic[]) => checkTargets({ executable: '' }, rules, requests, 8899)
  const result = await check(
    request,
    { ...request, status: null },
    { ...request, ruleId: second, startedAt: Date.now() - 61000 }
  )
  expect(result[first]).toMatchObject({ state: 'ready', tip: expect.stringContaining('401') })
  expect(result[second].state).toBe('unknown')
  const failed = await check(request, { ...request, ruleIds: [first, second], status: 0, error: '连接超时' })
  expect(failed[first].state).toBe('failed')
  expect(failed[second].tip).toContain('连接超时')
})
