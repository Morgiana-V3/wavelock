/** 手机浏览器列表，以及调试通道和浏览器的对应关系。 */
import { describe, expect, it } from 'vitest'
import { getSocketPackage, listBrowsers, parseFrontApp, pickVisible } from '@/main/module/mobile/browsers'
import { parseStatusBar } from '@/main/module/mobile/inspect'

const activity = (name: string) => '    priority=0 preferredOrder=0 isDefault=true\n    ' + name + '\n'

describe('手机浏览器', () => {
  it('默认浏览器最前，系统浏览器最后，其余按名称，不重复', async () => {
    const items = await listBrowsers(
      async (args) =>
        args.includes('resolve-activity')
          ? activity('com.quark.browser/com.ucpro.MainActivity')
          : '3 activities found:\n' +
            activity('com.android.chrome/com.google.android.apps.chrome.Main') +
            activity('com.quark.browser/com.ucpro.MainActivity') +
            activity('com.android.browser/.launch.SplashActivity') +
            activity('com.microsoft.emmx/.Main') +
            activity('org.example.web/.Main'),
      'PHONE1'
    )
    expect(items).toEqual([
      { id: 'com.quark.browser', name: '夸克' },
      { id: 'com.android.chrome', name: 'Chrome' },
      { id: 'com.microsoft.emmx', name: 'Edge' },
      { id: 'org.example.web', name: 'org.example.web' },
      { id: 'com.android.browser', name: '系统浏览器' }
    ])
  })

  it('没有默认浏览器时，不把系统选择器当成浏览器', async () => {
    const items = await listBrowsers(
      async (args) =>
        args.includes('resolve-activity') ? activity('com.android.intentresolver/.ResolverActivity') : '',
      'PHONE1'
    )
    expect(items).toEqual([])
  })

  it('按通道里的进程号找到所属浏览器', async () => {
    const run = async (args: string[]) => (args.includes('32644') ? 'com.android.browser\n' : '')
    expect(await getSocketPackage(run, 'PHONE1', 'browser_webview_devtools_remote_32644')).toBe(
      'com.android.browser'
    )
    expect(await getSocketPackage(run, 'PHONE1', 'chrome_devtools_remote')).toBe('com.android.chrome')
  })
})

it('读取主屏状态栏高度，忽略其他屏幕，隐藏时为 0', () => {
  const line = (width: number, height: number, isVisible: boolean) =>
    `  InsetsSource id=1 type=statusBars frame=[0,0][${width},${height}] visible=${isVisible} flags=\n`
  expect(parseStatusBar(line(976, 60, true) + line(1200, 144, true), 1200)).toBe(144)
  expect(parseStatusBar(line(1200, 144, false), 1200)).toBe(0)
  expect(parseStatusBar('', 1200)).toBe(0)
})

describe('跟随手机', () => {
  it('识别前台 App，桌面和系统界面不算', () => {
    const read = (name: string) =>
      parseFrontApp('    topResumedActivity=ActivityRecord{180001100 u0 ' + name + ' t18763}')
    expect(read('com.tencent.mobileqq/.activity.PublicTransFragmentActivity')).toEqual({
      id: 'com.tencent.mobileqq',
      name: 'QQ'
    })
    expect(read('com.miui.home/.launcher.Launcher')).toBeUndefined()
    expect(parseFrontApp('')).toBeUndefined()
  })

  it('选可见且最大的网页，都不可见时不选', () => {
    const page = (id: string, visible: boolean, width = 100) => ({
      id,
      view: { visible, empty: false, width, height: 100 }
    })
    expect(pickVisible([page('a', false, 900), page('b', true), page('c', true, 400)])?.id).toBe('c')
    expect(pickVisible([page('a', false)])).toBeUndefined()
  })
})
