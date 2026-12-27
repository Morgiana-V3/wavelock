/** 验证内置浏览器右键菜单按点中的内容给出对应操作。 */
import { expect, test, vi } from 'vitest'
import { buildPageMenu } from '@/main/module/managed/page-menu'

const flags = {
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: true,
  canDelete: false,
  canSelectAll: true,
  canEditRichly: false
}
const build = (params = {}) => {
  const actions = {
    canGoBack: true,
    canGoForward: false,
    back: vi.fn(),
    forward: vi.fn(),
    reload: vi.fn(),
    openTab: vi.fn(),
    copyText: vi.fn(),
    copyImage: vi.fn(),
    saveImage: vi.fn(),
    edit: vi.fn(),
    inspect: vi.fn()
  }
  const items = buildPageMenu(
    {
      linkURL: '',
      srcURL: '',
      mediaType: 'none',
      hasImageContents: false,
      selectionText: '',
      isEditable: false,
      editFlags: flags,
      pageURL: 'https://shop.example/list',
      ...params
    },
    actions
  )
  const click = (label: string) => (items.find((item) => item.label === label)?.click as () => void)()
  const labels = items.filter((item) => item.type !== 'separator').map((item) => item.label)
  return { actions, items, click, labels }
}

test('空白处给出导航、复制网址和检查', () => {
  const { labels, items, click, actions } = build()
  expect(labels).toEqual(['后退', '前进', '刷新', '复制网址', '检查'])
  expect(items.find((item) => item.label === '后退')?.enabled).toBe(true)
  expect(items.find((item) => item.label === '前进')?.enabled).toBe(false)
  click('复制网址')
  expect(actions.copyText).toHaveBeenCalledWith('https://shop.example/list')
  click('检查')
  expect(actions.inspect).toHaveBeenCalledOnce()
  expect(build({ pageURL: 'data:text/html,hi' }).labels).not.toContain('复制网址')
})

test('图片链接同时给出链接和图片操作', () => {
  const { labels, click, actions } = build({
    linkURL: 'https://shop.example/item',
    srcURL: 'https://shop.example/a.png',
    mediaType: 'image',
    hasImageContents: true
  })
  expect(labels).toEqual([
    '在新标签页中打开链接',
    '复制链接地址',
    '在新标签页中打开图片',
    '图片另存为…',
    '复制图片',
    '复制图片地址',
    '检查'
  ])
  click('在新标签页中打开链接')
  expect(actions.openTab).toHaveBeenCalledWith('https://shop.example/item')
  click('图片另存为…')
  expect(actions.saveImage).toHaveBeenCalledWith('https://shop.example/a.png')
})

test('非网页链接不能在新标签页打开', () => {
  const { items } = build({ linkURL: 'javascript:alert(1)' })
  expect(items.find((item) => item.label === '在新标签页中打开链接')?.enabled).toBe(false)
})

test('输入框按当前状态启用编辑操作，选中文字只给复制', () => {
  const { labels, items } = build({ isEditable: true })
  expect(labels).toEqual(['撤销', '重做', '剪切', '复制', '粘贴', '全选', '检查'])
  expect(items.find((item) => item.label === '粘贴')?.enabled).toBe(true)
  expect(items.find((item) => item.label === '剪切')?.enabled).toBe(false)
  expect(build({ selectionText: '订单' }).labels).toEqual(['复制', '检查'])
  expect(build({ selectionText: '  ' }).labels).toContain('刷新')
})
