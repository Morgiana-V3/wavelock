/** 内置浏览器的网页是系统原生图层，始终盖在界面上方。提示和通知需要避开它所在的区域。 */
const getNativeArea = () => {
  // 弹窗和右键菜单打开时，网页会暂时移开。
  if (document.querySelector('dialog[open], .component--context-menu')) return
  const rect = document.querySelector('.viewport-host')?.getBoundingClientRect()
  return rect?.width && rect.height ? rect : undefined
}

export { getNativeArea }
