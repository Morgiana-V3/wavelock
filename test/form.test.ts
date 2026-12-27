/** 从实际输入出发，核对表单、预检、导入与环境持久化的一致性。 */
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, onTestFinished } from 'vitest'
import { createRuleService } from '@/main/module/rule'
import {
  parseEndpoint,
  parseForm,
  createForm,
  inferMode,
  formatLine,
  ruleSchema,
  parseTable,
  parseBundle,
  type Action
} from '@/module/rule'

const getFile = async () => {
  const root = await mkdtemp(join(tmpdir(), 'wavelock-profile-'))
  onTestFinished(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return { path: join(root, 'profiles.json'), legacy: join(root, 'settings.json') }
}

const rule = (source: string, action: Action = { kind: 'observe' }): ReturnType<typeof ruleSchema.parse> => {
  const result = parseForm({ ...createForm(), source, action, mode: inferMode(source.split('?')[0]) })
  if (!result.success) throw new Error(result.message)
  return result.rule
}
const start = async (...args: Parameters<typeof createRuleService>) => {
  const settings = await createRuleService(...args)
  onTestFinished(settings.close)
  return settings
}

describe('表单和匹配解释', () => {
  it.each([
    ['status', 199, '状态码'],
    ['status', 204, 'JSON 正文'],
    ['status', 200.5, '整数'],
    ['delayMs', -1, '延迟'],
    ['json', '{', '有效的 JSON']
  ] as const)('错误指向具体输入框 %s (%s)', (field, value, message) => {
    const action = { kind: 'mock', status: 200, delayMs: 0, json: '{}', [field]: value } as const
    expect(parseForm({ ...createForm(), source: 'api.example.test', action })).toMatchObject({
      success: false,
      field,
      message: expect.stringContaining(message)
    })
  })
  it.each([
    '192.168.1.378',
    '127.1',
    '1',
    '127.0.0.1:0',
    'a:65536',
    '1.2.3.4/path',
    'https://127.0.0.1',
    'a@localhost',
    'bad host',
    'local..test',
    '1.2.3.4?query',
    '\\host',
    '[::2',
    '127.0.0.1:8010\r\nX:1'
  ])('拒绝无效服务器 %s', (input) => {
    expect(parseEndpoint(input)).toBeUndefined()
  })
  it('识别 IPv6、端口、大小写与无协议的来源；表单不保存参数', () => {
    expect(parseEndpoint('[::1]:8888')).toEqual({ hostname: '[::1]', port: 8888 })
    const source = rule('API.example.test/account?token=omitted')
    expect(source.site).toBe('api.example.test')
    expect(source.path).toBe('/account')
    expect(formatLine(rule('https://api.test:443'))).toBe(formatLine(rule('https://api.test')))
    expect(formatLine(rule('api.test:443'))).not.toBe(formatLine(rule('api.test')))
    expect(formatLine(source)).toBe('$api.example.test/account enable://capture')
  })
  it('表单用原生方法过滤、通配符和路径替换语法', () => {
    const mapped = rule('api.test/api/', {
      kind: 'forward',
      origin: 'http://127.0.0.1:5173/mock/',
      replacePrefix: true
    })
    const form = createForm(mapped)
    const saved = parseForm({ ...form, method: 'POST', includeChildren: true })
    expect(saved.success && formatLine(saved.rule)).toBe(
      '***.api.test/api/ http://127.0.0.1:5173/mock/ includeFilter://m:POST'
    )
    expect(parseForm(createForm(mapped))).toMatchObject({ success: true, rule: mapped })
  })
})

describe('批量导入', () => {
  it('两列表格保留地址方向，标记缺项，允许同域多条规则', () => {
    const batch = parseTable(
      [
        { source: '', target: '' },
        { source: '127.0.0.1', target: 'backend.local:8080' },
        { source: 'app.test/static/', target: 'http://127.0.0.1:5173/assets/' },
        { source: 'missing.test', target: '' },
        { source: 'same.test', target: '127.0.0.1' }
      ],
      [rule('same.test')]
    )
    expect(batch.rules).toHaveLength(3)
    expect(batch.rules[0]).toMatchObject({
      site: '127.0.0.1',
      action: { kind: 'host', address: 'backend.local:8080' }
    })
    expect(batch.rules[1]).toMatchObject({
      path: '/static/*',
      action: { kind: 'forward', replacePrefix: true }
    })
    expect(batch.issues.map((item) => item.line)).toEqual([4])
  })
  it('读取规则文件时校验格式并分配新标识，同域内容可以并存', () => {
    const first = rule('a.test')
    const text = JSON.stringify({ format: 'WAVELOCK/1', name: '开发', rules: [first] })
    const result = parseBundle(text, [])
    expect(result.rules[0].id).not.toBe(first.id)
    expect(result.rules[0].site).toBe('a.test')
    expect(parseBundle(text, [first]).issues).toEqual([])
    expect(parseBundle('{bad', []).issues).toHaveLength(1)
    expect(parseBundle('[]', []).issues).toHaveLength(1)
  })
})

describe('多个环境与升级', () => {
  it('旧版规则只迁移一次，不修改旧文件；早期示例换成普通域名', async () => {
    const { path, legacy } = await getFile()
    const demo = rule('api.test/demo')
    const online = rule('api.test/search')
    const old = JSON.stringify({
      recent: ['https://api.test'],
      rules: [
        { scope: 'demo', rule: demo },
        { scope: 'https://api.test', rule: online }
      ]
    })
    await writeFile(legacy, old)
    const settings = await start(path, legacy)
    expect(settings.warning).toBe('')
    expect(settings.getRules().map((item) => item.site)).toEqual(['demo.wavelock.test', 'https://api.test'])
    expect(settings.ruleText).toContain('$demo.wavelock.test/demo enable://capture')
    await settings.update({ kind: 'delete', id: demo.id })
    expect((await start(path, legacy)).getRules()).toHaveLength(1)
    expect(await readFile(legacy, 'utf8')).toBe(old)
  })
  it('旧配置里的示例标记、最近站点仍可读取，保存后不再写回', async () => {
    const { path } = await getFile()
    const id = randomUUID()
    const old = { recent: ['https://api.test'], activeId: id, port: 8899, isRecordingAll: false }
    const profile = { id, name: '默认环境', rules: [{ ...rule('api.test/demo'), site: '@demo' }] }
    await writeFile(path, JSON.stringify({ ...old, profiles: [profile] }))
    const settings = await start(path)
    expect(settings.warning).toBe('')
    expect(settings.getRules()[0].site).toBe('demo.wavelock.test')
    await settings.update({ kind: 'configure', port: 9000, isRecordingAll: false })
    const saved = await readFile(path, 'utf8')
    expect(saved).toContain('$demo.wavelock.test/demo')
    expect(JSON.parse(saved)).not.toHaveProperty('recent')
  })
  it('复制环境后可独立切换、修改、删除和恢复', async () => {
    const { path } = await getFile()
    const settings = await start(path)
    const first = settings.activeId
    const host = rule('host.test')
    await settings.update({ kind: 'save', rule: host })
    expect(settings.getRules()).toHaveLength(1)
    await settings.update({ kind: 'createProfile', name: '本机开发', isCopy: true })
    const local = settings.activeId
    expect(local).not.toBe(first)
    const copy = settings.getRules()[0]
    expect(copy.id).not.toBe(host.id)
    await settings.update({ kind: 'toggle', id: copy.id })
    await settings.update({ kind: 'renameProfile', name: '开发' })
    await settings.update({ kind: 'configure', port: 9081, isRecordingAll: true })
    await expect(
      settings.update({ kind: 'createProfile', name: '开发', isCopy: false })
    ).rejects.toMatchObject({ code: 'DUPLICATE_PROFILE' })
    const loaded = await start(path)
    expect(loaded.port).toBe(9081)
    expect(loaded.isRecordingAll).toBe(true)
    expect(loaded.profiles[1]).toMatchObject({ name: '开发', count: 1 })
    expect(loaded.getRules()[0].isEnabled).toBe(false)
    await loaded.update({ kind: 'selectProfile', id: first })
    expect(loaded.getRules()[0].isEnabled).toBe(true)
    await loaded.update({ kind: 'deleteProfile', id: first })
    expect(loaded.activeId).toBe(local)
    await expect(loaded.update({ kind: 'deleteProfile', id: local })).rejects.toMatchObject({
      code: 'LAST_PROFILE'
    })
  })
})

describe('游戏开发服务映射', () => {
  it('生成原生排除过滤器和上游代理，命中由引擎按行顺序决定', async () => {
    const { path } = await getFile()
    const service = await start(path)
    const routes = [
      rule('game.test', { kind: 'host', address: '127.0.0.1:8880', localHttp: true, exclude: '/shared/' }),
      rule('game.test/comm-htdocs/', { kind: 'host', address: '192.0.2.10', via: '127.0.0.1:9000' })
    ]
    await service.update({ kind: 'importRules', rules: routes })
    expect(service.ruleText).toBe(
      'game.test 127.0.0.1:8880 excludeFilter://*/shared/*\ngame.test/comm-htdocs/ 192.0.2.10 proxy://127.0.0.1:9000 enable://proxyHost'
    )
    const check = (path: string) => service.engine.inspect({ url: 'https://game.test' + path, method: 'GET' })
    expect(await check('/shared/a')).toEqual([])
    const hits = await check('/comm-htdocs/a')
    expect(hits.find((value) => value.name === 'host')?.port).toBe('8880')
    expect(hits.find((value) => value.name === 'proxy')?.matcher).toBe('proxy://127.0.0.1:9000')
  })
  it('拒绝把本机服务经上游回送、远程明文降级、无效排除和非本机上游', () => {
    for (const via of ['127.0.0.1', '10.0.0.1:1080', 'http://x.test:1', '127.0.0.1:65536', '127.1:123'])
      expect(() => rule('game.test', { kind: 'host', address: '192.0.2.51', via })).toThrow()
    expect(() =>
      rule('game.test', { kind: 'host', address: '127.0.0.1:8080', via: '127.0.0.1:7890' })
    ).toThrow()
    expect(() => rule('game.test', { kind: 'host', address: '10.0.0.1:8080', localHttp: true })).toThrow()
    expect(() => rule('game.test', { kind: 'host', address: '127.0.0.1', exclude: 'bad filter' })).toThrow()
  })
})
