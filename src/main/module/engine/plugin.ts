/** 加载入口仅接受桌面选中的包。规则只按名称引用已加载的接口。 */
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { Transform, type TransformCallback } from 'node:stream'
import { once } from 'node:events'
import { MessageChannel, Worker } from 'node:worker_threads'
import { z } from 'zod'
import { limit } from '@/config/limit'
import source from './plugin-worker.cjs?raw'
import type { Plan } from './match'
import { variable } from './parse'

const startPlugin = async (directory: string) => {
  const root = await realpath(directory)
  const manifest = z
    .object({ name: z.string().regex(/^whistle\.[\w-]+$/) })
    .parse(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')))
  const name = manifest.name.slice('whistle.'.length)
  const ws = createRequire(join(__dirname, 'plugin-worker.cjs')).resolve('ws')
  const worker = new Worker(source, {
    eval: true,
    workerData: { name, root, ws, max: limit.downloadBytes },
    resourceLimits: { maxOldGenerationSizeMb: 128 }
  })
  const stopped = new AbortController()
  const close = () => {
    if (stopped.signal.aborted) return
    stopped.abort()
    void worker.terminate()
  }
  worker.on('error', close)
  worker.once('exit', close)
  try {
    const [keys] = await once(worker, 'message', {
      signal: AbortSignal.any([stopped.signal, AbortSignal.timeout(6000)])
    })
    const hooks = new Set(z.array(z.string()).parse(keys))
    const run = async (
      key: string,
      originalReq: Record<string, unknown>,
      originalRes?: Record<string, unknown>,
      data?: Buffer
    ) => {
      if (!hooks.has(key)) return
      if (stopped.signal.aborted) throw new Error('插件已经关闭')
      const { port1, port2 } = new MessageChannel()
      try {
        const reply = once(port1, 'message', {
          signal: AbortSignal.any([stopped.signal, AbortSignal.timeout(6000)])
        })
        worker.postMessage(
          {
            channel: port2,
            key,
            originalReq,
            originalRes: originalRes && { ...originalRes, statusCode: originalRes.status },
            data
          },
          [port2]
        )
        const [result] = await reply
        if (!result?.ok) throw new Error('插件执行失败')
        return result.value as unknown
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') close()
        throw error
      } finally {
        port1.close()
      }
    }
    const stream = (key: string, originalReq: Record<string, unknown>) => {
      if (!hooks.has(key)) return
      const { port1, port2 } = new MessageChannel()
      let ack: TransformCallback | undefined
      let flush: TransformCallback | undefined
      const output = new Transform({
        transform(data: Buffer, _, done) {
          ack = done
          port1.postMessage({ data })
        },
        flush(done) {
          flush = done
          port1.postMessage({ end: true })
        },
        destroy(err, done) {
          port1.close()
          done(err)
        }
      })
      port1.on('message', (packet) => {
        if (packet.error) return output.destroy(new Error('插件数据管道异常'))
        if (packet.ack) {
          const done = ack
          ack = undefined
          done?.()
        }
        if (packet.data) output.push(Buffer.from(packet.data))
        if (packet.end) {
          if (flush) flush()
          else output.push(null)
        }
      })
      port1.on('close', () => {
        if (!output.destroyed) output.destroy(new Error('插件数据管道已关闭'))
      })
      worker.postMessage({ channel: port2, stream: true, key, originalReq }, [port2])
      return output
    }
    return { name, hooks, run, close, stream }
  } catch {
    close()
    throw new Error('插件加载失败，请检查包入口、依赖和导出的接口')
  }
}
type Plugin = Awaited<ReturnType<typeof startPlugin>>
type Op = Plan['actions'][number]
const originalRequest = (plan: Plan, op: Op, servername?: string) => {
  const name = op.hook?.name
  const url = new URL(plan.request.url)
  return {
    ...plan.request,
    fullUrl: url.href,
    url: url.pathname + url.search,
    clientIp: plan.clientIp,
    servername: servername ?? url.hostname,
    ruleValue: op.hook?.argument,
    pluginVars: plan.actions
      .filter((a) => a.type === '%' && variable.exec(a.raw)?.[1] === name)
      .map((a) => a.value),
    globalPluginVars: op.hook?.globals ?? [],
    pipeValue: op.type === 'pipe' ? op.hook?.argument : undefined,
    sniValue: op.type === 'sniCallback' ? op.hook?.argument : undefined,
    pluginValue: op.hook?.argument
  }
}
const pipeData = async (plan: Plan, key: string, bytes: Buffer) => {
  const op = plan.actions.find((action) => action.type === 'pipe' && action.hook?.native?.hooks.has(key))
  if (!op) return bytes
  const data = await op.hook!.native!.run(key, originalRequest(plan, op), plan.response, bytes)
  if (!(data instanceof Uint8Array)) throw new Error('插件返回无效正文')
  return Buffer.from(data)
}
export type { Plugin }
export { startPlugin, originalRequest, pipeData }
