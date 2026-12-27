/** 仅在用户打开系统代理时接入当前规则的域名。关闭、退出或外部切换时归还设置。 */
import { randomBytes } from 'node:crypto'
import { getErrorCode } from '@/main/lib/result'
import { createPac, type ManualRoute } from '@/main/module/proxy'
import type { Rule } from '@/module/rule'
import {
  openGuard,
  parseSettings,
  recover,
  unavailable,
  changed,
  restoreFailed,
  type Platform
} from './guard'

type Session = {
  port: number
  token: string
  revision: number
  script: string
  manual?: ManualRoute
  guard: ReturnType<typeof openGuard>
  timer?: ReturnType<typeof setInterval>
  active: boolean
}
type Options = Platform & { getRules: () => Rule[]; notify: (text: string) => void }

const createSystemProxy = (options: Options) => {
  let session: Session | undefined
  let pending = Promise.resolve()
  let disposed = false
  let recovering = false

  const dispatch = <T>(action: () => Promise<T>) => {
    const next = pending.then(action)
    pending = next.then(
      () => {},
      () => {}
    )
    return next
  }

  const cleanup = (item: Session) => {
    clearInterval(item.timer)
    item.guard.end()
    if (session === item) session = undefined
  }

  const restore = async () => {
    try {
      recovering = true
      return await recover(options)
    } finally {
      recovering = false
    }
  }
  const interrupted = async (item: Session, error?: unknown) => {
    if (item !== session) return
    cleanup(item)
    try {
      await restore()
      options.notify(
        getErrorCode(error) === 'SYSTEM_CHANGED' ? changed().message : '系统代理连接中断，已停止接管。'
      )
    } catch {
      options.notify(restoreFailed().message)
    }
  }
  const update = async (item: Session, command: string) => {
    if ((await item.guard.exchange(command)) !== 'ACTIVE') throw unavailable()
  }
  const enable = (port: number) =>
    dispatch(async () => {
      if (disposed || session) return
      const guard = openGuard(options, () => {
        void dispatch(async () => {
          if (session?.guard === guard) await interrupted(session)
        })
      })
      let item: Session | undefined
      try {
        const manual = parseSettings(await guard.exchange(), port)
        if (disposed) return guard.end()
        const token = randomBytes(16).toString('hex')
        const script = createPac(port, options.getRules(), [], manual)
        session = item = { port, token, script, manual, guard, revision: 1, active: false }
        await update(item, `start ${port} ${token}`)
        item.active = true
        const current = item
        current.timer = setInterval(() => {
          void dispatch(async () => {
            if (session !== current || disposed) return
            try {
              await update(current, 'check')
            } catch (error) {
              await interrupted(current, error)
            }
          })
        }, 2500)
        current.timer.unref()
      } catch (error) {
        guard.end()
        if (item) {
          cleanup(item)
          await restore()
        }
        throw error
      }
    })
  const disable = () =>
    dispatch(async () => {
      const item = session
      if (!item) return
      try {
        if ((await item.guard.exchange('stop')) !== 'RESTORED') throw restoreFailed()
        cleanup(item)
      } catch (error) {
        if (getErrorCode(error) === 'SYSTEM_RESTORE') throw error
        cleanup(item)
        await restore()
        if (getErrorCode(error) === 'SYSTEM_CHANGED') options.notify(changed().message)
      }
    })
  const refresh = () =>
    dispatch(async () => {
      const item = session
      if (!item?.active) return
      const script = createPac(item.port, options.getRules(), [], item.manual)
      if (script === item.script) return
      item.script = script
      try {
        await update(item, 'refresh ' + ++item.revision)
      } catch (error) {
        await interrupted(item, error)
      }
    })
  const getPac = (path: string) => {
    const item = session
    if (!item || !path.startsWith('/system/' + item.token + '/')) return
    if (/^[1-9][0-9]{0,9}\.pac$/.test(path.slice(path.lastIndexOf('/') + 1)) && path.split('/').length === 4)
      return item.script
  }
  const dispose = () => {
    disposed = true
    if (session) cleanup(session)
  }
  return {
    enable,
    disable,
    refresh,
    getPac,
    dispose,
    restore,
    get state() {
      return session?.active ? (session.manual ? ('manual' as const) : ('direct' as const)) : null
    },
    get manual() {
      return session?.active ? session.manual : undefined
    },
    get needsRestore() {
      return Boolean(session || recovering)
    }
  }
}

export { createSystemProxy }
