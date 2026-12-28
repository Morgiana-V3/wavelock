/** macOS 系统代理守护进程的入口，由主程序以 Node 方式启动。 */
import { execFile } from 'node:child_process'
import { open, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { createMacGuard, parseListeners, type Run } from '@/main/module/system/mac'

const write = (line: string) => process.stdout.write(line + '\n')
const run: Run = async (command, ...args) => {
  const { stdout } = await promisify(execFile)('/usr/sbin/' + command, args, { timeout: 5000 })
  return stdout
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** 同一时间只允许一个进程修改系统代理，上一个进程退出后再继续。 */
const lock = async (directory: string) => {
  const path = join(directory, 'system-proxy.lock')
  for (const deadline = Date.now() + 3000; Date.now() < deadline;) {
    try {
      const file = await open(path, 'wx', 0o600)
      await file.writeFile(String(process.pid))
      await file.close()
      return () => unlink(path).catch(() => undefined)
    } catch {
      const pid = Number(await readFile(path, 'utf8').catch(() => ''))
      if (pid && !isAlive(pid)) await unlink(path).catch(() => undefined)
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
}

const start = async ([action, directory]: string[]) => {
  if (action === 'listeners') {
    // 没有任何监听时 lsof 以错误码退出，按空列表处理。
    const stdout = await run('lsof', '-nP', '-iTCP', '-sTCP:LISTEN', '-Ftn').catch((error) => {
      if (error.code === 1) return String(error.stdout ?? '')
      throw error
    })
    return parseListeners(stdout).forEach(write)
  }
  if (!directory || (action !== 'watch' && action !== 'recover')) throw new Error('INVALID')
  const unlock = await lock(directory)
  if (!unlock) return write('BUSY')
  try {
    const guard = createMacGuard(run, directory)
    const recovery = await guard.recover()
    if (action === 'recover') return write(recovery)
    // 注销或关机时系统会要求退出，按管道断开处理，先恢复设置。
    const input = createInterface({ input: process.stdin })
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => input.close())
    await guard.listen(input, write)
  } finally {
    await unlock()
  }
}

process.stdout.on('error', () => undefined)
start(process.argv.slice(2))
  .then(() => process.exit(0))
  .catch(() => {
    write('FAILED')
    process.exit(1)
  })
