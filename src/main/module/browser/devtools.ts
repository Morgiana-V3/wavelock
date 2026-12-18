/** 快捷键只绑定到独立调试网页和它自己的开发者工具，窗口失焦后不影响其他软件。 */
import { Menu, type BrowserWindow, type Input } from 'electron'
import { isDevToolsKey } from '@/tool/shortcut'

const bindDevTools = (view: BrowserWindow, onChange: () => void) => {
  const page = view.webContents

  const isOpen = () => !page.isDestroyed() && page.isDevToolsOpened()

  const toggle = () => {
    if (page.isDestroyed()) return
    if (isOpen()) return page.closeDevTools()
    if (view.isMinimized()) view.restore()
    view.show()
    page.openDevTools({ mode: view.getContentSize()[0] < 800 ? 'bottom' : 'right' })
  }

  const handleInput = (event: Electron.Event, input: Input) => {
    if (input.type !== 'keyDown' || input.isComposing || !isDevToolsKey(input)) return
    event.preventDefault()
    if (!input.isAutoRepeat) toggle()
  }

  // 停靠的开发者工具有独立的输入焦点。它未交给网页的按键由当前窗口的快捷键接收。
  if (process.platform === 'win32') {
    const submenu = ['F12', 'Ctrl+Shift+I'].map((accelerator) => ({
      label: '切换开发者工具',
      accelerator,
      click: toggle
    }))
    view.setMenu(Menu.buildFromTemplate([{ label: '调试', submenu }]))
    view.setMenuBarVisibility(false)
  }

  page.on('before-input-event', handleInput)
  page.on('devtools-opened', onChange)
  page.on('devtools-closed', onChange)
  view.once('closed', () => {
    page.off('before-input-event', handleInput)
    page.off('devtools-opened', onChange)
    page.off('devtools-closed', onChange)
  })
  return { toggle, isOpen }
}

export { bindDevTools }
