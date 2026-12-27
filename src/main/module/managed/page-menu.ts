/** 内置浏览器网页里的右键菜单。Electron 默认不提供，这里按点中的内容给出与 Chrome 相同的常用操作。 */
import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron'

type PageActions = {
  canGoBack: boolean
  canGoForward: boolean
  back: () => void
  forward: () => void
  reload: () => void
  openTab: (url: string) => void
  copyText: (text: string) => void
  copyImage: () => void
  saveImage: (url: string) => void
  edit: (action: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll') => void
  inspect: () => void
}
type Params = Pick<
  ContextMenuParams,
  | 'linkURL'
  | 'srcURL'
  | 'mediaType'
  | 'hasImageContents'
  | 'selectionText'
  | 'isEditable'
  | 'editFlags'
  | 'pageURL'
>

const isWeb = (url: string) => /^https?:/i.test(url)

const buildPageMenu = (params: Params, actions: PageActions): MenuItemConstructorOptions[] => {
  const { linkURL, srcURL, editFlags } = params
  const hasSelection = Boolean(params.selectionText.trim())
  const groups: MenuItemConstructorOptions[][] = []
  if (linkURL) {
    groups.push([
      { label: '在新标签页中打开链接', enabled: isWeb(linkURL), click: () => actions.openTab(linkURL) },
      { label: '复制链接地址', click: () => actions.copyText(linkURL) }
    ])
  }
  if (params.mediaType === 'image' && srcURL) {
    groups.push([
      { label: '在新标签页中打开图片', enabled: isWeb(srcURL), click: () => actions.openTab(srcURL) },
      { label: '图片另存为…', click: () => actions.saveImage(srcURL) },
      { label: '复制图片', enabled: params.hasImageContents, click: actions.copyImage },
      { label: '复制图片地址', click: () => actions.copyText(srcURL) }
    ])
  }
  if (params.isEditable) {
    groups.push(
      [
        { label: '撤销', enabled: editFlags.canUndo, click: () => actions.edit('undo') },
        { label: '重做', enabled: editFlags.canRedo, click: () => actions.edit('redo') }
      ],
      [
        { label: '剪切', enabled: editFlags.canCut, click: () => actions.edit('cut') },
        { label: '复制', enabled: editFlags.canCopy, click: () => actions.edit('copy') },
        { label: '粘贴', enabled: editFlags.canPaste, click: () => actions.edit('paste') },
        { label: '全选', enabled: editFlags.canSelectAll, click: () => actions.edit('selectAll') }
      ]
    )
  } else if (hasSelection) groups.push([{ label: '复制', click: () => actions.edit('copy') }])
  if (!groups.length) {
    groups.push([
      { label: '后退', enabled: actions.canGoBack, click: actions.back },
      { label: '前进', enabled: actions.canGoForward, click: actions.forward },
      { label: '刷新', click: actions.reload }
    ])
    if (isWeb(params.pageURL))
      groups.push([{ label: '复制网址', click: () => actions.copyText(params.pageURL) }])
  }
  groups.push([{ label: '检查', click: actions.inspect }])
  return groups.flatMap((group, index) => (index ? [{ type: 'separator' as const }, ...group] : group))
}

export { buildPageMenu }
