/** 手机 App 不能调试时，为网页自动添加 log:// 规则。 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createRuleService } from '@/main/module/rule'
import { getLogSite, getLogSites, mutationSchema } from '@/module/rule'

const open = async (text: string) => {
  const folder = await mkdtemp(join(tmpdir(), 'wavelock-log-'))
  const service = await createRuleService(join(folder, 'settings.json'))
  onTestFinished(async () => {
    service.close()
    await rm(folder, { recursive: true, force: true })
  })
  await service.update({
    kind: 'editRules',
    profileId: service.activeId,
    revision: service.ruleRevision,
    text
  })
  return service
}

it('写在对应规则的下一行，保留过滤条件、注释和其他规则', async () => {
  const service = await open(
    '# 说明\na.test 127.0.0.1:8080 includeFilter://m:POST # 备注\nb.test 127.0.0.1:9000\n# c.test 127.0.0.1:7000'
  )
  await service.update({ kind: 'addLogRules', sites: ['b.test', 'a.test', 'new.test'] })
  expect(service.ruleText).toBe(
    [
      'new.test log://phone',
      '# 说明',
      'a.test 127.0.0.1:8080 includeFilter://m:POST # 备注',
      'a.test log://phone',
      'b.test 127.0.0.1:9000',
      'b.test log://phone',
      '# c.test 127.0.0.1:7000'
    ].join('\n')
  )
  const plan = service.engine.match({ url: 'https://a.test/', method: 'GET' })
  expect(plan.actions.find((item) => item.type === 'log')?.value).toBe('phone')
})

it('重复添加不会产生多余的规则，空环境也能添加', async () => {
  const service = await open('')
  await service.update({ kind: 'addLogRules', sites: ['a.test', 'a.test'] })
  await service.update({ kind: 'addLogRules', sites: ['a.test'] })
  expect(service.ruleText).toBe('a.test log://phone')
  expect(getLogSites(service.getRules())).toEqual([{ site: 'a.test', isLogged: true }])
})

it('只列出已启用规则里的具体域名', async () => {
  const service = await open(
    'a.test 127.0.0.1:8080\n# b.test 127.0.0.1:8080\n*.c.test 127.0.0.1:8080\nd.test log://demo\n* 127.0.0.1:8080'
  )
  expect(getLogSites(service.getRules())).toEqual([
    { site: 'a.test', isLogged: false },
    { site: 'd.test', isLogged: true }
  ])
})

it('只接受具体域名，不能借此写入其他规则', () => {
  expect(getLogSite('https://a.test:8443/')).toBe('https://a.test:8443')
  for (const text of ['', '*.a.test', '127.0.0.1', '[::1]', 'a b']) expect(getLogSite(text)).toBeUndefined()
  for (const site of ['a.test 127.0.0.1', 'a.test\nb.test', '*.a.test', 'a.test/path', '127.0.0.1'])
    expect(mutationSchema.safeParse({ kind: 'addLogRules', sites: [site] }).success).toBe(false)
})
