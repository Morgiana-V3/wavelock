/** 原文是唯一持久化的规则，表单、开关和删除操作不能影响其他行。 */
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createRuleService } from '@/main/module/rule'
import { formatLine, formatRuleText, ruleSchema, setComment, type Action } from '@/module/rule'

const create = (site: string, action: Action, path = '/*') =>
  ruleSchema.parse({ id: randomUUID(), isEnabled: true, site, path, method: '*', action })
const fixture = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wavelock-rules-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'profiles-v3.json')
  const previous = join(dir, 'profiles-v2.json')
  const start = async () => {
    const service = await createRuleService(path, undefined, previous)
    onTestFinished(service.close)
    return service
  }
  return { start, path, previous }
}

describe('规则文本投影', () => {
  it('五种表单均只生成原生指令，JSON 保留大整数、字符串空格和 #', () => {
    const actions = [
      create('demo.test', { kind: 'host', address: '127.0.0.1:8080' }),
      create(
        'demo.test',
        { kind: 'forward', origin: 'http://localhost:8081/v2/', replacePrefix: true },
        '/api/*'
      ),
      create('demo.test', { kind: 'observe' }),
      create('demo.test', { kind: 'skip' }),
      create(
        'demo.test',
        { kind: 'mock', status: 202, delayMs: 12, json: '{ "id": 9007199254740993, "tag": "a # b" }' },
        '/mock'
      )
    ]
    expect(formatRuleText(actions)).toBe(
      [
        'demo.test 127.0.0.1:8080',
        'demo.test/api/ http://localhost:8081/v2/',
        'demo.test enable://capture',
        'demo.test enable://hide',
        '$demo.test/mock statusCode://202 resType://json resBody://({"id":9007199254740993,"tag":"a\\u0020\\u0023\\u0020b"}) resDelay://12'
      ].join('\n')
    )
    expect(setComment('\t' + formatLine(actions[0]), true)).toBe('\t# demo.test 127.0.0.1:8080')
    expect(setComment('  # demo.test 127.0.0.1', false)).toBe('  demo.test 127.0.0.1')
  })

  it('允许同模式多行并保持注释、顺序和排版，拒绝过期编辑', async () => {
    const { start, path } = await fixture()
    const service = await start()
    const source = [
      '## 环境',
      '',
      '  app.test\t127.0.0.1:8080   # 开发服务',
      'app.test    resHeaders://(x-hello=ok)   includeFilter://m:POST',
      '# 127.0.0.1 a.test b.test',
      ''
    ].join('\n')
    const command = {
      kind: 'editRules',
      text: source,
      profileId: service.activeId,
      revision: service.ruleRevision
    } as const
    await service.update(command)
    await expect(service.update(command)).rejects.toMatchObject({ code: 'STALE_RULES' })
    const [host, headers, other] = service.getRules()
    expect(host.row?.start).toBe(3)
    expect(headers.action.kind).toBe('native')
    expect(other.row?.patterns).toEqual(['a.test', 'b.test'])
    expect(other.isEnabled).toBe(false)
    await service.update({ kind: 'toggle', id: other.id })
    expect(service.ruleText).toBe(source.replace('# 127.', '127.'))
    await service.update({ kind: 'toggle', id: other.id })
    await service.update({
      kind: 'save',
      rule: ruleSchema.parse({ ...host, action: { kind: 'host', address: '127.0.0.1:9000' } })
    })
    expect(service.ruleText).toBe(source.replace(':8080', ':9000'))
    expect(service.getRules()[0].id).toBe(host.id)
    await service.update({ kind: 'delete', id: headers.id })
    expect(service.ruleText).not.toContain('resHeaders')
    const restored = await start()
    expect(restored.ruleText).toBe(service.ruleText)
    expect(JSON.parse(await readFile(path, 'utf8')).profiles[0].rules).toBeUndefined()
  }, 15000)

  it('原地改写单行后保留该行和其他行的 ID，前置新行不影响已有 ID', async () => {
    const { start } = await fixture()
    const service = await start()
    const save = (text: string) =>
      service.update({
        kind: 'editRules',
        profileId: service.activeId,
        revision: service.ruleRevision,
        text
      })
    await save(
      'a.test/ host://localhost:8080\n# 备注\nwss://a.test ws://localhost:8080\nb.test 127.0.0.1:3000'
    )
    const before = service.getRules().map((item) => item.id)
    const lines = service.ruleText.split('\n')
    lines[0] = 'a.test/ host://localhost:8081'
    await save(lines.join('\n'))
    expect(service.getRules().map((item) => item.id)).toEqual(before)
    await save('c.test 127.0.0.1:4000\n' + service.ruleText)
    const after = service.getRules().map((item) => item.id)
    expect(after.slice(1)).toEqual(before)
    expect(before).not.toContain(after[0])
  })
  it('临时规则前置生效且不落盘，撤销后恢复原文匹配，问题行号仍对应原文', async () => {
    const { start, path } = await fixture()
    const service = await start()
    await service.update({
      kind: 'editRules',
      profileId: service.activeId,
      revision: service.ruleRevision,
      text: 'a.test 127.0.0.1:8080'
    })
    const revision = service.ruleRevision
    const target = async () =>
      String((await service.engine.inspect({ url: 'http://a.test/', method: 'GET' }))[0]?.port)
    expect(await target()).toContain('8080')
    await expect(service.addOverride({ text: 'a.test unsupported://x', ttlMs: 1000 })).rejects.toMatchObject({
      code: 'INVALID_RULES'
    })
    const item = await service.addOverride({
      text: 'a.test 127.0.0.1:9090',
      ttlMs: 60_000,
      label: '切到 9090'
    })
    expect(await target()).toContain('9090')
    expect(service.ruleRevision).toBe(revision)
    expect(service.getRules()).toHaveLength(1)
    expect(service.getEffectiveRules().map((rule) => rule.id)).toEqual([
      item.rules[0].id,
      service.getRules()[0].id
    ])
    expect(await readFile(path, 'utf8')).not.toContain('9090')
    expect(await service.removeOverrides([item.id])).toBe(1)
    expect(await target()).toContain('8080')
    expect(service.getEffectiveRules()).toBe(service.getRules())
  })
  it('读取上一版的纯文本环境，不重排、不丢失注释，保存时只更新格式标记并去掉停用的字段', async () => {
    const { start, path } = await fixture()
    const id = randomUUID()
    const text = '## 旧环境\n  app.test\t127.0.0.1:8080  # 开发\n# app.test enable://hide\n'
    const stored = JSON.stringify({
      format: 'whistle',
      port: 8899,
      activeId: id,
      isRecordingAll: false,
      recent: [],
      profiles: [{ id, name: '本地', ruleText: text }]
    })
    await writeFile(path, stored)
    const settings = await start()
    expect(settings.warning).toBe('')
    expect(settings.ruleText).toBe(text)
    expect(settings.getRules().map((rule) => rule.isEnabled)).toEqual([true, false])
    expect(await readFile(path, 'utf8')).toBe(stored)
    await settings.update({ kind: 'configure', port: 8899, isRecordingAll: false })
    const { recent: _, ...kept } = JSON.parse(stored)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ ...kept, format: 'wavelock' })
    expect((await start()).ruleText).toBe(text)
  })

  it('升级时把旧环境的结构化配置一次转成原文，原文件不变', async () => {
    const { start, previous, path } = await fixture()
    const id = randomUUID()
    const a = create('game.test', {
      kind: 'host',
      address: '127.0.0.1:8080',
      exclude: '/shared/',
      localHttp: true
    })
    const b = {
      ...create('cdn.test', { kind: 'host', address: '192.0.2.1', via: '127.0.0.1:7890' }),
      isEnabled: false
    }
    const old = JSON.stringify({
      activeId: id,
      recent: [],
      port: 8899,
      isRecordingAll: false,
      profiles: [
        {
          id,
          name: '调试',
          rules: [a, b],
          ruleText:
            '## 测试\n game.test  127.0.0.1:8080  排除 /shared/  # 映射\n\n# cdn.test  192.0.2.1  经 127.0.0.1:7890\n'
        }
      ]
    })
    await writeFile(previous, old)
    const settings = await start()
    expect(settings.ruleText).toBe(
      '## 测试\n game.test 127.0.0.1:8080 excludeFilter://*/shared/*  # 映射\n\n# cdn.test 192.0.2.1 proxy://127.0.0.1:7890 enable://proxyHost\n'
    )
    expect(settings.getRules().map((item) => item.isEnabled)).toEqual([true, false])
    await settings.update({ kind: 'toggle', id: settings.getRules()[1].id })
    expect(await readFile(previous, 'utf8')).toBe(old)
    expect(JSON.parse(await readFile(path, 'utf8')).format).toBe('wavelock')
  }, 15000)
})
