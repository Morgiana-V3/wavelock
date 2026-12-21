/** WebSocket 和隧道保留传输层字节顺序，未声明管道时不创建额外的流。 */
import { Transform } from 'node:stream'
import { invokeHook } from './script'
import { originalRequest } from './plugin'
import type { Plan } from './match'

const bytePipe = (plan: Plan, phase: string) => {
  const op = plan.actions.find((action) => action.type === 'pipe')
  if (!op || op.hook?.native) return
  const write = async (data: Buffer) => {
    const result: Buffer[] = []
    for (let offset = 0; offset < data.length; offset += 16384) {
      const block = data.subarray(offset, offset + 16384)
      const next = await invokeHook(plan, op, { phase, bytes: Array.from(block) })
      if (next === null) result.push(block)
      else if (
        Array.isArray(next) &&
        next.length <= 65536 &&
        next.every((n) => Number.isInteger(n) && n >= 0 && n < 256)
      )
        result.push(Buffer.from(next))
      else throw new Error('管道需要返回字节数组')
    }
    return Buffer.concat(result)
  }
  return new Transform({
    transform(chunk: Buffer, _, done) {
      write(chunk).then((data) => done(null, data), done)
    }
  })
}
const socketPipes = (plan: Plan, prefix: string, side: 'Req' | 'Res') => {
  const op = plan.actions.find((item) => item.type === 'pipe' && item.hook?.native)
  if (!op) return [bytePipe(plan, prefix + (side === 'Req' ? 'Send' : 'Receive'))]
  return ['Read', 'Write'].map((stage) =>
    op.hook?.native?.stream(prefix + side + stage, originalRequest(plan, op))
  )
}
export { bytePipe, socketPipes }
