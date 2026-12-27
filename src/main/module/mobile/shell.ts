/** 常驻的手机命令通道。每次单独启动 adb 约需 100 毫秒，复用同一个通道只需约 10 毫秒。 */
import { spawn, type ChildProcess } from 'node:child_process'
import { problem } from '@/main/lib/result'

/** 单引号内的内容不会被手机 shell 展开。 */
const quoteShell = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

type Launch = (command: string, args: string[]) => ChildProcess

const launch: Launch = (command, args) =>
  spawn(command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })

/** 命令按顺序逐条执行，返回该条命令的输出。通道断开后，下一条命令会重新建立。 */
const createPhoneShell = (options: { adb: string; serial: string; timeoutMs?: number; launch?: Launch }) => {
  let child: ChildProcess | undefined
  let text = ''
  let seq = 0
  let last: Promise<unknown> = Promise.resolve()
  let waiter: { mark: string; done: (value: string) => void; fail: () => void } | undefined

  const drop = (target?: ChildProcess) => {
    if (target && target !== child) return
    child = undefined
    text = ''
    waiter?.fail()
  }

  const open = () => {
    if (child) return child
    const next = (options.launch ?? launch)(options.adb, ['-s', options.serial, 'shell'])
    child = next
    text = ''
    next.stdout?.on('data', (data: Buffer) => {
      if (next !== child) return
      text += data.toString()
      const end = waiter ? text.indexOf(waiter.mark) : -1
      if (!waiter || end < 0) return
      const value = text.slice(0, end).trim()
      text = ''
      waiter.done(value)
    })
    next.stdin?.on('error', () => drop(next))
    next.once('error', () => drop(next))
    next.once('close', () => drop(next))
    return next
  }

  const send = (command: string) =>
    new Promise<string>((resolve, reject) => {
      const mark = '@wavelock-' + ++seq + '@'
      const settle = (action: () => void) => {
        clearTimeout(timer)
        waiter = undefined
        action()
      }
      const fail = () => settle(() => reject(problem('ADB_FAILED', '手机连接已中断，请检查 USB 数据线。')))
      const timer = setTimeout(() => {
        const stuck = child
        drop(stuck)
        stuck?.kill()
      }, options.timeoutMs ?? 4000)
      waiter = { mark, done: (value) => settle(() => resolve(value)), fail }
      open().stdin?.write(command + ' 2>&1; echo ' + mark + '\n')
    })

  const run = (command: string) => {
    const result = last.then(() => send(command))
    last = result.catch(() => undefined)
    return result
  }

  /** 先让已写入的命令执行完，再关闭通道。 */
  const close = () =>
    last.then(() => {
      const old = child
      drop(old)
      old?.stdin?.end()
    })

  return { run, close }
}

type PhoneShell = ReturnType<typeof createPhoneShell>
type Step = { merge: boolean; run: () => Promise<unknown> }

/** 操作按顺序发送。手机还没处理完时，连续的移动只保留最新位置，避免画面跟不上手。 */
const createInputQueue = () => {
  const steps: Step[] = []
  let active: Promise<void> | undefined

  const drain = async () => {
    try {
      for (let step = steps.shift(); step; step = steps.shift()) await step.run()
    } finally {
      steps.length = 0
      active = undefined
    }
  }

  return (step: Step) => {
    const tail = steps.at(-1)
    if (step.merge && tail?.merge) steps[steps.length - 1] = step
    else steps.push(step)
    active ??= Promise.resolve().then(drain)
    return active
  }
}

export type { PhoneShell }
export { createInputQueue, createPhoneShell, quoteShell }
