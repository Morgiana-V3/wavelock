/** 列出手机上的浏览器，并判断调试通道属于哪个 App。 */
type PhoneBrowser = { id: string; name: string }
type Run = (args: string[]) => Promise<string>

const appNames: Record<string, string> = {
  'com.android.chrome': 'Chrome',
  'com.quark.browser': '夸克',
  'com.android.browser': '系统浏览器',
  'com.huawei.browser': '华为浏览器',
  'com.heytap.browser': 'OPPO 浏览器',
  'com.vivo.browser': 'vivo 浏览器',
  'com.sec.android.app.sbrowser': '三星浏览器',
  'com.microsoft.emmx': 'Edge',
  'org.mozilla.firefox': 'Firefox',
  'com.tencent.mtt': 'QQ 浏览器',
  'com.UCMobile': 'UC 浏览器',
  'com.tencent.mm': '微信',
  'com.tencent.mobileqq': 'QQ'
}
const parsePackages = (text: string) =>
  [...text.matchAll(/^\s*([\w.]+)\/[\w.$]+\s*$/gm)].map((match) => match[1]!)

/** 手机自带的通用浏览器，很少用来调试 */
const systemBrowser = 'com.android.browser'

/** 默认浏览器排在最前，自带的系统浏览器排在最后，其余按名称排序。 */
const listBrowsers = async (runAdb: Run, serial: string): Promise<PhoneBrowser[]> => {
  const query = (args: string[]) =>
    runAdb(['-s', serial, 'shell', 'cmd', 'package', ...args])
      .then(parsePackages)
      .catch(() => [])
  const view = ['-a', 'android.intent.action.VIEW', '-c', 'android.intent.category.BROWSABLE']
  const main = ['-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.APP_BROWSER']
  const [preferred, all] = await Promise.all([
    query(['resolve-activity', '--brief', ...view, '-d', 'http://127.0.0.1']),
    query(['query-activities', '--brief', '--query-flags', '131072', ...main])
  ])
  // 没有设默认浏览器时，系统返回的是选择器，不是浏览器。
  const defaultId = preferred.find((id) => !/^android$|resolver/i.test(id))
  const rank = (id: string) => (id === defaultId ? 0 : id === systemBrowser ? 2 : 1)
  return [...new Set([...(defaultId ? [defaultId] : []), ...all])]
    .map((id) => ({ id, name: appNames[id] ?? id }))
    .sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name, 'zh-CN'))
}

/** 读取前台 App 的包名。桌面和系统界面不算，返回空。 */
const parseFrontApp = (text: string) => {
  const match = /ResumedActivity[=:]\s*ActivityRecord\{\S+ u\d+ ([\w.]+)\/([\w.$]+)/.exec(text)
  if (!match || /launcher|systemui|\.home\b/i.test(match[1] + '/' + match[2])) return
  const id = match[1]!
  return { id, name: appNames[id] ?? id }
}

type PageView = { view?: { visible?: boolean; empty?: boolean; width?: number; height?: number } }

/** 选出手机正在显示的网页，同时有多个时取面积最大的，都不可见时返回空。 */
const pickVisible = <T extends PageView>(pages: T[]) => {
  const area = ({ view }: T) => (view?.width ?? 0) * (view?.height ?? 0)
  return pages.filter(({ view }) => view?.visible && !view.empty).sort((a, b) => area(b) - area(a))[0]
}

/** Chrome 的通道名固定，其他浏览器和 App 在末尾带进程号，按进程查包名。 */
const getSocketPackage = async (runAdb: Run, serial: string, socket: string) => {
  const pid = /_(\d+)$/.exec(socket)?.[1]
  if (!pid) return socket === 'chrome_devtools_remote' ? 'com.android.chrome' : ''
  const name = await runAdb(['-s', serial, 'shell', 'ps', '-p', pid, '-o', 'NAME=']).catch(() => '')
  return name.trim().split(':')[0]!
}

export type { PhoneBrowser }
export { listBrowsers, getSocketPackage, parseFrontApp, pickVisible }
