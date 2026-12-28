/** 界面按电脑系统显示不同的安装方法和窗口按钮。 */
const isMac = navigator.userAgent.includes('Macintosh')

const adbCommand = isMac
  ? 'brew install --cask android-platform-tools'
  : 'winget install Google.PlatformTools'
const adbName = isMac ? 'adb' : 'adb.exe'

export { isMac, adbCommand, adbName }
