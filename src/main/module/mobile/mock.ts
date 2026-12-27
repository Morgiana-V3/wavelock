/** 手机网页的临时模拟。模拟按手机保存，切换或重新接入网页后继续生效，断开手机时清除。 */
import { problem } from '@/main/lib/result'
import { createMocks, isDelayOnly, type Mock, type MockInput, type Paused } from '@/main/module/managed/mock'

type Send = (method: string, params: Record<string, unknown>) => Promise<unknown>
type Session = {
  serial: string
  /** 只发往本次会话。不同会话的拦截编号会重复，不能把延迟中的请求交给后来的会话。 */
  send: Send
  note: (networkId: string, text: string) => void
  applied: string
  task: Promise<unknown>
  isOffline: boolean
  handling: number
  isDeferred: boolean
}

const describeHit = (mock: Mock) =>
  (isDelayOnly(mock) ? '手机延迟 ' + mock.delayMs + ' ms' : '手机模拟响应') +
  (mock.label ? '：' + mock.label : '') +
  '（' +
  mock.id.slice(0, 8) +
  '）'
/** 对全部地址断网时，页面的在线状态也要一起变化。 */
const isPageOffline = (mock: Mock) =>
  mock.failure === 'internetDisconnected' && /^\*+$/.test(mock.pattern) && !mock.method && !mock.times

const createPhoneMocks = () => {
  const stores = new Map<string, ReturnType<typeof createMocks>>()
  let session: Session | undefined

  const sync = (target: Session): Promise<unknown> => {
    const store = stores.get(target.serial)
    const isOffline = !!store?.list().some(isPageOffline)
    if (isOffline !== target.isOffline) {
      target.isOffline = isOffline
      void target
        .send('Network.emulateNetworkConditions', {
          offline: isOffline,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1
        })
        .catch(() => undefined)
    }
    const patterns = store?.patterns() ?? []
    // Fetch.disable 会放行仍在暂停中的请求，等延迟交付完成后再关闭拦截。
    if (!patterns.length && target.handling) {
      target.isDeferred = true
      return target.task
    }
    const next = JSON.stringify(patterns)
    if (next === target.applied) return target.task
    target.applied = next
    target.task = target.send(
      patterns.length ? 'Fetch.enable' : 'Fetch.disable',
      patterns.length ? { patterns } : {}
    )
    return target.task
  }
  const refresh = (serial: string) => {
    if (session?.serial === serial) void sync(session).catch(() => undefined)
  }

  const add = async (serial: string, input: MockInput) => {
    let store = stores.get(serial)
    if (!store) {
      store = createMocks(() => refresh(serial), { canDelayReal: true })
      stores.set(serial, store)
    }
    const mock = store.add(input)
    try {
      if (session?.serial === serial) await sync(session)
    } catch {
      store.remove([mock.id])
      throw problem('MOCK_FAILED', '手机网页未能开启请求拦截，请重新接入网页后再试。')
    }
    return mock
  }

  /** 省略 id 时移除全部，省略 serial 时包含所有手机。 */
  const remove = (id?: string, serial?: string) => {
    let removed = 0
    for (const [key, store] of stores)
      if (!serial || key === serial) removed += store.remove(id ? [id] : undefined)
    return removed
  }

  /** 接入网页时调用，返回本次会话的拦截处理。 */
  const open = (input: Pick<Session, 'serial' | 'send' | 'note'>) => {
    const target: Session = {
      ...input,
      applied: '[]',
      task: Promise.resolve(),
      isOffline: false,
      handling: 0,
      isDeferred: false
    }
    session = target
    const handle = async (paused: Paused) => {
      const release = () => target.send('Fetch.continueRequest', { requestId: paused.requestId })
      const store = stores.get(target.serial)
      target.handling++
      try {
        if (store) await store.handle(target.send, paused, (id, mock) => target.note(id, describeHit(mock)))
        else await release()
      } catch {
        await release().catch(() => undefined)
      } finally {
        target.handling--
        if (!target.handling && target.isDeferred && session === target) {
          target.isDeferred = false
          refresh(target.serial)
        }
      }
    }
    return { handle, start: () => sync(target) }
  }

  return {
    add,
    remove,
    open,
    close: () => {
      session = undefined
    },
    list: () => [...stores].flatMap(([serial, store]) => store.list().map((item) => ({ ...item, serial }))),
    dispose: () => {
      session = undefined
      for (const store of stores.values()) store.dispose()
      stores.clear()
    }
  }
}

export { createPhoneMocks }
