/** 推送证书到手机：只放文件并打开系统页面，不能把推送成功说成已经安装。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const adb = vi.hoisted(() => ({ sdk: '35', missing: [] as string[], opened: [] as string[], pushed: '' }))

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: (
    _file: string,
    args: string[],
    _options: object,
    done: (error: Error | null, result: { stdout: string; stderr: string }) => void
  ) => {
    let stdout = ''
    let stderr = ''
    if (args[0] === 'devices') stdout = 'List of devices attached\nPHONE1  device model:Any_Phone'
    if (args.includes('ro.build.version.sdk')) stdout = adb.sdk
    if (args.includes('push')) adb.pushed = args.at(-1)!
    if (args.includes('am')) {
      const action = args.at(-1)!
      adb.opened.push(action)
      if (adb.missing.includes(action)) stderr = 'Error: Activity not started, unable to resolve Intent'
    }
    done(null, { stdout, stderr })
  }
}))

const push = async () => {
  const { createUsbMobile } = await import('@/main/module/mobile/usb')
  const usb = createUsbMobile({
    onChange: () => undefined,
    getSystemManual: () => undefined,
    getProxyPort: () => 8899
  })
  return usb.pushCertificate('PHONE1', Buffer.from('cert'))
}

beforeEach(() => Object.assign(adb, { sdk: '35', missing: [], opened: [], pushed: '' }))

describe('推送证书到手机', () => {
  it('Android 11 及以上打开安全设置，并说明还没有安装', async () => {
    const { page, message } = await push()
    expect(adb.pushed).toBe('/sdcard/Download/wavelock-ca.crt')
    expect(adb.opened).toEqual(['android.settings.SECURITY_SETTINGS'])
    expect(page).toBe('security')
    expect(message).toContain('还没有安装')
  })

  it('Android 10 及以下直接打开证书文件选择窗口', async () => {
    adb.sdk = '29'
    expect((await push()).page).toBe('picker')
    expect(adb.opened).toEqual(['android.credentials.INSTALL'])
  })

  it('命令没有失败但输出报错时，换下一个入口', async () => {
    adb.missing = ['android.settings.SECURITY_SETTINGS']
    expect((await push()).page).toBe('settings')
  })

  it('所有入口都打不开时，请用户自己打开设置', async () => {
    adb.missing = ['android.settings.SECURITY_SETTINGS', 'android.settings.SETTINGS']
    const { page, message } = await push()
    expect(page).toBeNull()
    expect(message).toContain('请在手机上打开「设置」')
  })
})
