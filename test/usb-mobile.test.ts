/** Android USB 调试的设备解析、Windows 代理读取与无 ADB 时的友好降级逻辑测试。 */
import { describe, expect, it } from 'vitest'
import { createUsbMobile, parseAdbDevices, parseWindowsProxyRegistry } from '@/main/module/mobile/usb'
import { parseDevToolsSockets, pickPng } from '@/main/module/mobile/inspect'

describe('Android USB 调试模块', () => {
  it('正确解析 adb devices -l 输出中的多种设备状态与机型名', () => {
    const sample = [
      'List of devices attached',
      '* daemon not running; starting now at tcp:5037',
      'R5CW123456A            device product:dm1qxxx model:SM_S9110 device:dm1q transport_id:1',
      '12345678               unauthorized usb:1-2 transport_id:2',
      'emulator-5554          offline transport_id:3',
      ''
    ].join('\n')
    expect(parseAdbDevices(sample)).toEqual([
      { serial: 'R5CW123456A', state: 'device', model: 'SM S9110' },
      { serial: '12345678', state: 'unauthorized', model: '12345678' },
      { serial: 'emulator-5554', state: 'offline', model: 'emulator-5554' }
    ])
  })

  it('正确解析 Windows 注册表中的本机上游代理与排除列表', () => {
    const stdout = [
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
      '    ProxyEnable    REG_DWORD    0x1',
      '    ProxyServer    REG_SZ    127.0.0.1:10808',
      '    ProxyOverride    REG_SZ    <local>;localhost;127.*;192.168.*',
      ''
    ].join('\r\n')
    expect(parseWindowsProxyRegistry(stdout, 8899)).toEqual({
      server: '127.0.0.1:10808',
      bypass: ['<local>', 'localhost', '127.*', '192.168.*']
    })
  })

  it('支持 protocol=host:port 格式，并忽略未开启或指向 WAVELOCK 自身端口的代理', () => {
    const proto = [
      '    ProxyEnable    REG_DWORD    0x1',
      '    ProxyServer    REG_SZ    http=localhost:7890;https=localhost:7890'
    ].join('\n')
    expect(parseWindowsProxyRegistry(proto, 8899)).toEqual({
      server: '127.0.0.1:7890',
      bypass: []
    })

    const disabled = [
      '    ProxyEnable    REG_DWORD    0x0',
      '    ProxyServer    REG_SZ    127.0.0.1:10808'
    ].join('\n')
    expect(parseWindowsProxyRegistry(disabled, 8899)).toBeUndefined()

    const selfPort = [
      '    ProxyEnable    REG_DWORD    0x1',
      '    ProxyServer    REG_SZ    127.0.0.1:8899'
    ].join('\n')
    expect(parseWindowsProxyRegistry(selfPort, 8899)).toBeUndefined()
  })

  it('无效的自定义 adb.exe 路径会返回明确提示', async () => {
    const usb = createUsbMobile({
      onChange: () => undefined,
      getSystemManual: () => undefined,
      getProxyPort: () => 8899
    })
    await expect(usb.setAdbPath('C:/non-existent/adb.exe')).rejects.toThrow(/不存在/)
  })

  it('正确解析 Android /proc/net/unix 中的 Chrome 与 WebView DevTools 套接字并优先排列 Chrome', () => {
    const sample = [
      '0000000000000000: 00000002 00000000 00010000 0001 01 12345 @webview_devtools_remote_21988',
      '0000000000000000: 00000002 00000000 00010000 0001 01 12346 @chrome_devtools_remote',
      '0000000000000000: 00000002 00000000 00010000 0001 01 12347 @chrome_devtools_remote',
      '0000000000000000: 00000002 00000000 00010000 0001 01 12348 @other_socket'
    ].join('\n')
    expect(parseDevToolsSockets(sample)).toEqual(['chrome_devtools_remote', 'webview_devtools_remote_21988'])
  })

  it('双屏手机在截图前输出警告时仍取到完整图片', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    expect(pickPng(png)).toEqual(png)
    expect(pickPng(Buffer.concat([Buffer.from('[Warning] Multiple displays were found\n'), png]))).toEqual(
      png
    )
    expect(() => pickPng(Buffer.from('error: closed'))).toThrow(/截图/)
  })
})
