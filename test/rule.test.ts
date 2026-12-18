/** 入口校验、优先级和按站点持久化。 */
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createRuleService } from '@/main/module/rule'
import { ruleSchema, settingsSchema, legacySchema, type Rule } from '@/module/rule'
import { commandSchema } from '@/module/workbench'
import { parseAddress, changeOrigin } from '@/tool/address'

const createRule = (path: string, method: Rule['method'] = '*'): ReturnType<typeof ruleSchema.parse> => ({
  id: randomUUID(),
  site: 'api.example.com',
  path,
  method,
  isEnabled: true,
  action: { kind: 'mock', status: 200, json: '{"message":"ok"}', delayMs: 0 }
})

describe('目标地址与匹配路径', () => {
  it.each([
    '',
    'javascript:alert(1)',
    'https://user:pw@example.com',
    'file:///d:/index.html',
    'ftp://example.com',
    'https://ex ample.com',
    '123:4',
    '//example.com'
  ])('拒绝 %s', (value) => {
    expect(parseAddress(value)).toBeNull()
  })
  it('自动补齐本机和常规站点的协议', () => {
    expect(parseAddress(' localhost:3000/demo ')?.href).toBe('http://localhost:3000/demo')
    expect(parseAddress('example.com')?.href).toBe('https://example.com/')
    expect(parseAddress('[::1]:8888')?.origin).toBe('http://[::1]:8888')
  })
  it('更换服务时双斜杠路径不能改变目标站点', () => {
    const result = changeOrigin(
      new URL('http://localhost:3000//example.com/test?a=3'),
      'http://127.0.0.1:6000'
    )
    expect(result.href).toBe('http://127.0.0.1:6000//example.com/test?a=3')
  })
  it.each(['../path', '//other', '/a/*/b', '/test?foo', '/../../b', '/a/./b', '/api/with space'])(
    '非法路径 %s',
    (path) => {
      expect(ruleSchema.safeParse(createRule(path)).success).toBe(false)
    }
  )
  it('不保存非法 JSON、无正文状态或含凭据的转发', () => {
    const rule = createRule('/test')
    expect(ruleSchema.safeParse({ ...rule, action: { ...rule.action, json: 'not JSON' } }).success).toBe(
      false
    )
    expect(ruleSchema.safeParse({ ...rule, action: { ...rule.action, status: 204 } }).success).toBe(false)
    expect(
      ruleSchema.safeParse({ ...rule, action: { kind: 'forward', origin: 'https://alice:abc@example.com' } })
        .success
    ).toBe(false)
    expect(
      ruleSchema.parse({ ...rule, action: { kind: 'forward', origin: 'localhost:7000/' } }).action
    ).toMatchObject({ origin: 'http://localhost:7000' })
  })
})

describe('工作台输入', () => {
  it('界面操作与本机配置复用相同的校验规则', () => {
    const rule = createRule('/orders')
    const invalid = { ...rule, path: '/orders?token=x' }
    expect(commandSchema.safeParse({ kind: 'save', rule }).success).toBe(true)
    expect(commandSchema.safeParse({ kind: 'save', rule: invalid }).success).toBe(false)
    expect(legacySchema.safeParse({ recent: [], rules: [{ scope: 'demo', rule: invalid }] }).success).toBe(
      false
    )
    const id = randomUUID()
    const settings = {
      activeId: id,
      recent: [],
      isRecordingAll: false,
      port: 8899,
      profiles: [{ id, name: '测试', rules: [rule] }]
    }
    expect(settingsSchema.safeParse(settings).success).toBe(true)
    expect(settingsSchema.safeParse({ ...settings, activeId: randomUUID() }).success).toBe(false)
    expect(ruleSchema.safeParse({ ...rule, site: 'https://example.com/path' }).success).toBe(false)
  })
  it('拒绝无效网卡、未知操作和缺失规则标识', () => {
    expect(commandSchema.safeParse({ kind: 'connect', address: '192.168.31.1' }).success).toBe(true)
    expect(commandSchema.safeParse({ kind: 'connect', address: 'wifi' }).success).toBe(false)
    expect(commandSchema.safeParse({ kind: 'other' }).success).toBe(false)
    expect(commandSchema.safeParse({ kind: 'toggle' }).success).toBe(false)
  })
})

describe('本机配置', () => {
  const getFile = async () => {
    const root = await mkdtemp(join(tmpdir(), 'wavelock-config-'))
    return { path: join(root, 'settings.json'), clear: () => rm(root, { recursive: true, force: true }) }
  }

  it('同一模式允许多行，按标识编辑各自的行，重启时从原文重新生成列表', async () => {
    const config = await getFile()
    try {
      const service = await createRuleService(config.path)
      onTestFinished(service.close)
      const first = createRule('/orders')
      await service.update({ kind: 'save', rule: first })
      await service.update({ kind: 'save', rule: createRule('/orders') })
      expect(service.getRules()).toHaveLength(2)
      await service.update({ kind: 'toggle', id: first.id })
      await service.remember('https://example.com')
      const restored = await createRuleService(config.path)
      onTestFinished(restored.close)
      expect(restored.getRules()[1].isEnabled).toBe(false)
      expect(restored.getRules()[0].isEnabled).toBe(true)
      expect(restored.getRules()[0].site).toBe('api.example.com')
      expect(restored.recent).toEqual(['https://example.com'])
      await restored.update({ kind: 'delete', id: restored.getRules()[0].id })
      expect(restored.getRules()[0].isEnabled).toBe(false)
      await restored.update({ kind: 'delete', id: restored.getRules()[0].id })
      expect(restored.getRules()).toHaveLength(0)
    } finally {
      await config.clear()
    }
  })

  it('损坏配置不会被自动覆盖', async () => {
    const config = await getFile()
    const warning = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await writeFile(config.path, '{partial')
      const service = await createRuleService(config.path)
      onTestFinished(service.close)
      expect(service.warning).toContain('已保留原文件')
      await service.remember('https://example.com')
      expect(await readFile(config.path, 'utf8')).toBe('{partial')
      expect(warning).toHaveBeenCalledOnce()
    } finally {
      warning.mockRestore()
      await config.clear()
    }
  })
})
