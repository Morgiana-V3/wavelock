/** 只验证请求详情的解码、脱敏、临时存储及按需显示。 */
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, deflateSync, gzipSync, zstdCompressSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { limit } from '@/config/limit'
import { readPreview, createCapture, privacy } from '@/main/module/capture'
import { createBodyCache } from '@/main/module/capture/cache'
import { pageOffsets, prettyJson, splitSourceMap } from '@/renderer/tool/payload'

const webp = 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA'
const fixture = {
  source: 'proxy',
  type: 'Fetch',
  method: 'POST',
  headers: { 'content-type': 'application/json', Authorization: 'Bearer private' },
  url: new URL('https://local.test/app?import&ids=1&ids=2&token=private')
} as const

describe('详情预览', () => {
  it('按字节区分实际 WebP、脚本、SVG 和不可解码的二进制内容', () => {
    const image = Buffer.from(webp, 'base64')
    expect(readPreview(gzipSync(image), 'image/webp', 'gzip')).toEqual({
      image: 'data:image/webp;base64,' + webp
    })
    const script = 'export default "/avatar.webp"'
    expect(readPreview(Buffer.from(script), 'text/javascript')).toBe(script)
    expect(readPreview(Buffer.from('<svg/>'), 'image/svg+xml')).toBe('<svg/>')
    expect(readPreview(Buffer.from('<html/>'), 'image/png')).toEqual({ reason: 'encoding' })
    expect(readPreview(Buffer.from([0, 2, 4]), 'application/octet-stream')).toEqual({ reason: 'binary' })
    expect(readPreview(Buffer.from([1, 2, 3]), 'text/plain', 'gzip')).toEqual({ reason: 'encoding' })
    expect(readPreview(Buffer.from('é', 'latin1'), 'text/plain; charset=iso-8859-1')).toBe('é')
  })
  it('处理压缩 JSON 和错误类型，保留大整数、重复键、转义与原始间距', () => {
    const input =
      '{"n":9007199254740993123,"n":1e-8,"items":[{},true,null,[]],"label":"x\\"}]y","password":{"key":"private"}}'
    const raw = readPreview(brotliCompressSync(deflateSync(input)), 'text/plain', 'deflate, br')
    const masked = privacy.getPreview(raw, 'text/plain')
    expect(readPreview(zstdCompressSync(input), 'application/json', 'zstd')).toBe(input)
    const capture = createCapture(() => {})
    const id = capture.start({ ...fixture, type: '' })
    capture.finish(id, { status: 200, body: raw, type: 'text/plain' })
    expect(capture.getRequests()[0].resource).toBe('api')
    expect(masked).toBe(input.replace('{"key":"private"}', '"[已隐藏]"'))
    const display = prettyJson(masked)!
    expect(display).toContain('\n  "n": 9007199254740993123,\n  "n": 1e-8')
    expect(JSON.parse(display)).toEqual(JSON.parse(masked))
    expect(prettyJson(JSON.stringify(masked))).toBe(display)
    expect(prettyJson('not json')).toBeUndefined()
    expect(prettyJson('{')).toBeUndefined()
    expect(prettyJson('null', true)).toBe('null')
  })
  it('脱敏参数和表单中的嵌套 JSON，保留无等号参数与重复键', () => {
    const data = 'data=' + encodeURIComponent('{"name":"ok","token":"private"}') + '&a=1&a=2&b'
    const text = privacy.getPreview(data, 'application/x-www-form-urlencoded')
    expect(decodeURIComponent(text)).toContain('"token":"[已隐藏]"')
    expect(text).toContain('&a=1&a=2&b')
    expect(privacy.maskAddress(fixture.url)).toMatch(/\?import&ids=1&ids=2&token=/)
    const value = privacy.getHeaders({ Referer: fixture.url.href, Cookie: 'private', ETag: 'version' })
    expect(value.etag).toBe('version')
    expect(JSON.stringify(value)).not.toContain('private')
  })
  it('仅折叠脚本末尾内联 Source Map，分段拼接不丢 Unicode 字符', () => {
    const code = 'export default "/icon.webp"'
    const map = '//# sourceMappingURL=data:application/json;base64,eyJhIjoxfQ=='
    expect(splitSourceMap(code + '\n' + map)).toEqual({ code, map })
    expect(splitSourceMap(code + '\n' + map + '\nrun()').map).toBe('')
    const raw = '1234567🌊\nabcdef\n1234567890'
    const offsets = pageOffsets(raw, 8)
    const pieces = offsets.map((start, i) => raw.slice(start, offsets[i + 1]))
    expect(pieces.join('')).toBe(raw)
    expect(pieces.every((piece) => Buffer.from(piece).toString() === piece)).toBe(true)
  })
  it('临时文件不可直接读取正文，篡改不回显、淘汰清空时删除', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'wavelock-preview-test-'))
    const cache = createBodyCache(folder, limit.inlineBytes * 2)
    try {
      const text = 'secret-data'.repeat(6500)
      expect(cache.store('small', 'ok')).toBe(false)
      expect(cache.store('a', text)).toBe(true)
      expect(await cache.load('a')).toBe(text)
      const name = join(folder, (await readdir(folder))[0])
      const bytes = await readFile(name)
      expect(bytes.includes('secret-data')).toBe(false)
      bytes[0] ^= 1
      await writeFile(name, bytes)
      expect(await cache.load('a')).toEqual({ reason: 'storage' })
      cache.store('b', { image: text })
      expect(await cache.load('b')).toEqual({ image: text })
      expect(await cache.load('a')).toEqual({ reason: 'evicted' })
      cache.remove('b')
      expect(await readdir(folder)).toHaveLength(0)
    } finally {
      cache.remove('a')
      cache.remove('b')
      await rm(folder, { recursive: true, force: true })
    }
  })
  it('超出旧上限的正文按需读取，概览无正文，清空后不能重新加载', async () => {
    const capture = createCapture(() => {})
    const value = 'A'.repeat(2 * 1024 * 1024)
    const id = capture.start({ ...fixture, body: JSON.stringify({ value, secret: 'private' }) })
    try {
      const content = JSON.stringify({ value, tail: '最后一项' })
      capture.finish(id, { status: 200, type: 'application/json', body: content })
      const summary = await capture.loadDetail(id, 'none')
      expect(summary?.responseBody).toBe('')
      expect(summary?.requestBody).toBe('')
      expect(summary?.requestOmitted).toContain('authorization')
      const request = await capture.loadDetail(id, 'request')
      expect(request?.responseBody).toBe('')
      expect(JSON.parse(request!.requestBody).value).toBe(value)
      expect(request?.requestBody).not.toContain('private')
      const response = await capture.loadDetail(id, 'response')
      expect(response?.requestBody).toBe('')
      expect(response?.responseBody).toBe(content)
      expect(prettyJson(content)).toContain('"tail": "最后一项"')
      capture.clear(true)
      const pending = capture.loadDetail(id, 'response')
      capture.clear()
      expect(await pending).toBeUndefined()
      expect(await capture.loadDetail(id)).toBeUndefined()
    } finally {
      capture.clear()
    }
  })
})
