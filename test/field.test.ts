/** 字段修改不得破坏未勾选的值，也不得把隐藏字段从预览还原到工作台。 */
import { describe, it, expect } from 'vitest'
import { isJson, collectFields, fieldLabel, fieldList, type ResponseEdit } from '@/module/response'
import { replaceFields } from '@/main/module/proxy/fields'

const edit: ResponseEdit = {
  key: 'GET https://api.test/data',
  fields: [
    { path: ['result', 0, 'a.b'], value: '下一个节目 "海风"' },
    { path: ['result', 0, 'enabled'], value: false },
    { path: ['count'], value: 2 }
  ]
}
describe('JSON 字段编辑器', () => {
  it('只列出可以安全修改的现有字段，键中的点和数字不会与数组索引混淆', () => {
    const values = collectFields(
      '{"result":[{"a.b":"abc","enabled":true,"key":"secret"}],"count":1,"apiKey":"abc","token":"t","foo":"[已隐藏]","nil":null,"tooBig":999999999999999999,"__proto__":"value","phone":"123"}'
    )
    expect(values.map((item) => fieldLabel(item.path))).toEqual([
      'result[0]["a.b"]',
      'result[0].enabled',
      'count'
    ])
    expect(values.map((item) => item.path)).toEqual(edit.fields.map((field) => field.path))
    expect(collectFields('invalid')).toEqual([])
  })
  it('拒绝同路径重复提交、危险键、隐藏字段和超长替换值', () => {
    expect(fieldList.safeParse(edit.fields).success).toBe(true)
    expect(fieldList.safeParse([...edit.fields, ...edit.fields]).success).toBe(false)
    for (const key of [
      '__proto__',
      'constructor',
      'prototype',
      'authorization',
      'cookie',
      'password',
      'session',
      ''
    ]) {
      expect(fieldList.safeParse([{ path: [key], value: 'demo' }]).success).toBe(false)
    }
    expect(fieldList.safeParse([{ path: ['title'], value: 'a'.repeat(2049) }]).success).toBe(false)
  })
  it('仅替换源文本中选中的基本类型，不重排、不舍入其他字段或移除换行', () => {
    const raw = '{\r\n "result": [{"a.b":"abc","enabled":true}], "count": 1,\n "number":90071992547409939 }'
    const result = replaceFields(raw, edit)
    expect(result.changes).toBe(3)
    expect(result.body).toBe(
      '{\r\n "result": [{"a.b":"下一个节目 \\"海风\\"","enabled":false}], "count": 2,\n "number":90071992547409939 }'
    )
  })
  it('类型变化、键重名、缺值、不合法的正文或签名保护期间不会改坏原文', () => {
    const one = { ...edit, fields: [edit.fields[2]] }
    for (const text of [
      '{"count":"abc"}',
      '{"count":1,"count":2}',
      '[]',
      '{"count":null}',
      '{"count":1,}',
      '{"count":1} //bad',
      'invalid'
    ]) {
      expect(replaceFields(text, one)).toMatchObject({
        body: text,
        changes: 0,
        changeNote: expect.any(String)
      })
    }
    expect(replaceFields('{"count":1}', edit).changes).toBe(0)
    expect(isJson('application/hal+json;charset=utf-8')).toBe(true)
    expect(isJson('application/json; charset=gbk')).toBe(false)
    expect(isJson('text/html')).toBe(false)
  })
})
