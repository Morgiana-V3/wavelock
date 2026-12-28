/** 通过私有管道与代理守护进程通信，渲染层不能指定可执行程序、PAC 地址或系统配置。 */
import { spawn, execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { problem } from '@/main/lib/result'
import { parseEndpoint } from '@/module/rule'
import type { ManualRoute } from '@/main/module/proxy'

type Helper = { executable: string; args?: string[]; env?: Record<string, string> }
type Platform = Helper & { directory: string }
const unavailable = () =>
  problem('SYSTEM_UNAVAILABLE', '无法连接系统代理组件，请检查程序文件和系统代理设置。')
const incompatible = () =>
  problem(
    'SYSTEM_UNSUPPORTED',
    '现有代理配置无法安全合并，已保留原设置。可在「代理设置」中选择应用单独接入。'
  )
const changed = () => problem('SYSTEM_CHANGED', '系统代理已被其他程序更改，WAVELOCK 已停止接管。')
const restoreFailed = () => problem('SYSTEM_RESTORE', '未能恢复原代理，请检查系统代理设置后重试。')

/** 只接受能够原样保留的单个 HTTP 代理和主机名例外。复杂列表不能静默改成直连。 */
const parseSettings = (line: string, port: number): ManualRoute | undefined => {
  if (line === 'MANAGED') throw problem('SYSTEM_MANAGED', '系统代理由组织管理，无法更改。')
  if (line === 'EXISTING_PAC')
    throw problem('SYSTEM_PAC', '已有自动配置脚本正在使用，已保留原设置。可在「代理设置」中单独接入应用。')
  if (line === 'UNSUPPORTED') throw incompatible()
  if (line === 'BUSY') throw problem('SYSTEM_BUSY', '另一份 WAVELOCK 正在管理系统代理，请先关闭它。')
  const match = /^READY (\d{1,2}) ([A-Za-z0-9+/=]+|-) ([A-Za-z0-9+/=]+|-)$/.exec(line)
  if (!match) throw unavailable()
  const flags = Number(match[1])
  if (flags & ~11) throw incompatible()
  if (!(flags & 2)) return
  const server = Buffer.from(match[2], 'base64')
    .toString('utf8')
    .trim()
    .replace(/^http:\/\//i, '')
  const parsed = parseEndpoint(server)
  if (!parsed?.port || parsed.hostname + ':' + parsed.port !== server.toLowerCase()) throw incompatible()
  if (['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) && parsed.port === port)
    throw problem('SYSTEM_LOOP', '原系统代理已指向这个端口，请先换一个 WAVELOCK 端口。')
  const raw = match[3] === '-' ? '' : Buffer.from(match[3], 'base64').toString('utf8')
  const bypass = raw
    .toLowerCase()
    .split(';')
    .map((value) => value.trim())
    .filter(Boolean)
  if (bypass.some((value) => value !== '<local>' && !/^[a-z0-9.*?_-]+$/.test(value)) || raw.length > 16384)
    throw incompatible()
  return { server, bypass }
}

/** 只有上次未正常退出且 PAC 仍属于本程序时才恢复。 */
const recover = async ({ directory, executable, args = [], env }: Platform) => {
  if (!existsSync(join(directory, 'system-proxy-v1.dat'))) return
  try {
    const { stdout } = await promisify(execFile)(executable, [...args, 'recover', directory], {
      env: { ...process.env, ...env },
      windowsHide: true,
      timeout: 6000
    })
    if (!['IDLE', 'RESTORED', 'CHANGED'].includes(stdout.trim())) throw restoreFailed()
    return stdout.trim()
  } catch {
    throw restoreFailed()
  }
}

const openGuard = ({ executable, directory, args = [], env }: Platform, onExit: () => void) => {
  const child = spawn(executable, [...args, 'watch', directory], {
    env: { ...process.env, ...env },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore']
  })
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const lines = reader[Symbol.asyncIterator]()
  let closed = false
  const end = () => {
    if (closed) return
    closed = true
    child.stdin.end()
  }
  child.once('error', () => reader.close())
  child.stdin.on('error', () => reader.close())
  child.once('close', () => {
    if (!closed) onExit()
    closed = true
  })
  const exchange = async (command?: string) => {
    if (closed) throw unavailable()
    if (command) child.stdin.write(command + '\n')
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      const response = await Promise.race([
        lines.next(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(unavailable()), 6000)
        })
      ])
      if (response.done || response.value === 'FAILED') throw unavailable()
      if (response.value === 'CHANGED') throw changed()
      if (response.value === 'RESTORE_FAILED') throw restoreFailed()
      return response.value
    } finally {
      clearTimeout(timeout)
    }
  }
  return { exchange, end }
}

export type { Helper, Platform }
export { openGuard, recover, parseSettings, unavailable, changed, restoreFailed }
