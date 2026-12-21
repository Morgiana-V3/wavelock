import { it, expect } from 'vitest'
import { compile } from '@/main/module/engine/compile'
import { projectRows } from '@/main/module/rule/projection'
import { rulePreview } from '@/renderer/tool/rule'
const preview = (line: string) => rulePreview(projectRows(compile(line).rows)[0])
it('只解释本行的匹配、路径、目标和上游行为，反向和注释写法也可预览', () => {
  const result = preview('app.test 127.0.0.1:8001 enable://proxyHost excludeFilter://*/comm-htdocs/*')
  expect(result.warning).toBe('')
  expect(result.tip).toContain('匹配　app.test')
  expect(result.tip).toContain('127.0.0.1:8001 · 保留 Host')
  expect(result.tip).toContain('允许与主机映射同时生效')
  expect(result.tip).toContain('排除路径　/comm-htdocs/*')
  expect(preview('app.test/common 192.0.2.1/common').tip).toContain('转发至　192.0.2.1/common')
  expect(preview('# 192.0.2.1 login.test').tip).toContain('已注释 · 不生效\n匹配　login.test')
  expect(
    preview('* proxy://127.0.0.1:12639 lineProps://proxyHostOnly excludeFilter://host=<local>').tip
  ).toContain('排除目标　本机地址')
})
it('提示疑似目录、重复协议、未支持的操作和缺失条件，保留原规则行为', () => {
  const text = 'app.test 127.0.0.1:8080 excludeFilter://comm-htdocs'
  expect(preview(text).warning).toContain('*/comm-htdocs/*')
  expect(compile(text).lines.length).toBe(1)
  expect(preview('wss://https://app.test wss://127.0.0.1:8080').warning).toContain('两个协议')
  expect(preview('app.test badOption://1').warning).toContain('本行未执行')
  expect(preview('app.test 127.0.0.1 badOption://1').warning).toContain('已跳过')
  const { issues } = compile('# comment\napp.test\n@{missing}\napp.test statusCode://201')
  expect(Object.keys(issues)).toEqual(['2', '3'])
  expect(issues[2]).toContain('缺少目标')
  expect(compile('app.test 127.0.0.1:99999').issues[1]).toContain('端口')
  expect(preview('app.test resDelay://350').tip).toContain('350 ms')
})
