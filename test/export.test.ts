/** 在临时目录验证保存位置与文件名，避免导出误写或覆盖已有文件。 */
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createExporter } from '@/main/lib/export'
import { destinationSchema, exportName } from '@/module/export'

describe('导出表单', () => {
  it.each([
    '',
    '  ',
    '.',
    '..',
    '..\\rules',
    '../rules',
    'C:\\a',
    'x:y',
    'a.',
    'AUX',
    'COM2.json',
    'Lpt¹',
    'NUL .ini',
    'ConOut$',
    'a\0b',
    'x'.repeat(101)
  ])('拒绝无效文件名 %s', (name) => {
    expect(exportName.safeParse(name).success).toBe(false)
  })
  it('只接受声明过的目录，拒绝调用方提供的绝对路径', async () => {
    expect(destinationSchema.safeParse({ name: '规则', folder: 'D:/' }).success).toBe(false)
    expect(destinationSchema.safeParse({ name: '规则', folder: 'desktop', path: 'D:/' }).success).toBe(false)
    const select = vi.fn(async () => undefined)
    await expect(createExporter(select)({ folder: 'browse', name: '../rules' }, '{}')).rejects.toMatchObject({
      code: 'EXPORT_NAME'
    })
    expect(select).not.toHaveBeenCalled()
  })
  it('关闭文件夹选择器时保留填好的表单', async () => {
    const save = createExporter(async () => undefined)
    await expect(save({ folder: 'browse', name: '调试' }, '[]')).rejects.toMatchObject({
      code: 'EXPORT_CANCELLED'
    })
  })
  it('由主进程决定导出格式并拒绝覆盖文件', async () => {
    const path = await mkdtemp(join(tmpdir(), 'wavelock-save-'))
    onTestFinished(() => rm(path, { recursive: true, force: true }))
    const save = createExporter(async () => path)
    const destination = { folder: 'downloads', name: '  本地联调  ' } as const
    const data = Buffer.from([1, 2, 3])
    await save(destination, '[]')
    const source = '# note\napi.test 127.0.0.1:8080\n'
    await save(destination, source, 'rules')
    expect(await readFile(join(path, '本地联调.txt'), 'utf8')).toBe(source)
    await save(destination, data)
    await expect(save(destination, '{}')).rejects.toMatchObject({ code: 'EXPORT_EXISTS' })
    expect(await readFile(join(path, '本地联调.json'), 'utf8')).toBe('[]')
    expect(await readFile(join(path, '本地联调.cer'))).toEqual(data)
    expect(await readdir(path)).toHaveLength(3)
  })
})
