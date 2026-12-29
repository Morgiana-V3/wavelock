/** 调试浏览器换用本机浏览器时的查找顺序。 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { findBrowser, listBrowsers } from '@/main/module/managed/chrome'

let root = ''
const install = (path: string) => {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '')
  return file
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'wavelock-browsers-'))
  vi.stubEnv('PROGRAMFILES', root)
  vi.stubEnv('PROGRAMFILES(X86)', '')
  vi.stubEnv('LOCALAPPDATA', '')
  vi.stubEnv('WAVELOCK_BROWSER', '')
  onTestFinished(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })
})

it.runIf(process.platform === 'win32')('默认浏览器优先，不支持时使用已安装的浏览器', () => {
  install('Google/Chrome/Application/chrome.exe')
  const brave = install('BraveSoftware/Brave-Browser/Application/brave.exe')
  expect(findBrowser('external', brave.toUpperCase()).id).toBe('brave')
  expect(listBrowsers(brave).map((item) => [item.id, item.isDefault])).toEqual([
    ['brave', true],
    ['chrome', false]
  ])
  expect(findBrowser('external', 'C:\\Firefox\\firefox.exe').id).toBe('chrome')
  expect(findBrowser('chrome', brave).id).toBe('chrome')
  expect(() => findBrowser('edge')).toThrow('未找到 Microsoft Edge')
})

it.runIf(process.platform === 'win32')('没有可用浏览器时说明原因，环境变量指定的优先', () => {
  expect(() => findBrowser('external')).toThrow('没有找到可用的浏览器')
  const custom = install('Other/Other.exe')
  vi.stubEnv('WAVELOCK_BROWSER', custom)
  expect(findBrowser('external')).toEqual({ id: 'custom', name: 'Other', path: custom })
})
