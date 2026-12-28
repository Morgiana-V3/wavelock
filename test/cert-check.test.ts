/** 手机证书检查：用信任和不信任根证书的客户端各访问一次检测页，结果以电脑收到的请求为准。 */
import 'reflect-metadata'
import { X509CertificateGenerator, SubjectAlternativeNameExtension } from '@peculiar/x509'
import { request } from 'node:https'
import { afterEach, describe, expect, it } from 'vitest'
import { createCertCheck, getAppName } from '@/main/module/mobile/cert-check'

const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' }
const calls: string[][] = []
let root = ''

const check = createCertCheck({
  runAdb: async (args) => {
    calls.push(args)
    return ''
  },
  issue: async () => {
    const keys = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify'])
    const cert = await X509CertificateGenerator.createSelfSigned({
      name: 'CN=Test',
      keys,
      signingAlgorithm: algorithm,
      extensions: [new SubjectAlternativeNameExtension([{ type: 'ip', value: '127.0.0.1' }])]
    })
    root = cert.toString('pem')
    const key = Buffer.from(await crypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64')
    return {
      cert: root,
      key: Buffer.from(`-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----\n`)
    }
  }
})

const visit = async (url: string, agent: string, ca?: string) => {
  const html = await (await fetch(url)).text()
  const secureUrl = /fetch\('(https:[^']+)'/.exec(html)![1]
  await new Promise<void>((resolve) => {
    request(secureUrl + agent, { ca }, (res) => res.resume().on('end', () => resolve()))
      .on('error', () => resolve())
      .end()
  })
  return (
    await fetch(url + '/result?id=' + agent, { method: 'POST', headers: { 'user-agent': agent } })
  ).text()
}

afterEach(async () => {
  await check.stop()
  calls.length = 0
})

describe('手机证书检查', () => {
  it('信任证书的 App 显示已生效，不信任的显示未生效，结果分开保留', async () => {
    const { url } = await check.start('PHONE1')
    expect(await visit(url, 'Chrome', root)).toBe('trusted')
    expect(await visit(url, 'MicroMessenger')).toBe('untrusted')
    expect(check.state!.results.map(({ app, status }) => [app, status])).toEqual([
      ['微信', 'untrusted'],
      ['Chrome', 'trusted']
    ])
  })

  it('指定浏览器时用它打开检测页', async () => {
    await check.start('PHONE1', 'com.android.chrome')
    expect(calls.at(-1)!.slice(-2)).toEqual(['-p', 'com.android.chrome'])
  })

  it('用默认浏览器打开，停止后移除映射并关闭服务', async () => {
    const { url } = await check.start('PHONE1')
    expect(calls.at(-1)).not.toContain('-p')
    await check.stop()
    expect(calls.filter((args) => args.includes('--remove'))).toHaveLength(2)
    await expect(fetch(url)).rejects.toThrow()
  })

  it('两个端口分别明确映射，避免 adb 登记互相覆盖后崩溃', async () => {
    await check.start('PHONE1')
    const phonePorts = calls.filter((args) => args.includes('--no-rebind')).map((args) => args.at(-2))
    expect(new Set(phonePorts).size).toBe(2)
    expect(phonePorts).not.toContain('tcp:0')
  })

  it('按 UA 识别 App，国产浏览器和微信不会被当成 Chrome', () => {
    expect(getAppName('Mozilla/5.0 Chrome/120 Mobile MicroMessenger/8.0')).toBe('微信')
    expect(getAppName('Mozilla/5.0 Chrome/120 Quark/7.0')).toBe('夸克')
    expect(getAppName('Mozilla/5.0 (Linux; Android 15; Pixel) Chrome/140 Mobile')).toBe('Chrome')
  })
})
