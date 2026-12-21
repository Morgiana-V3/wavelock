/** 仅由桌面手动选择的可信 Node 包在独立工作线程运行。资源文件从不在这里求值。 */
const { parentPort, workerData } = require('node:worker_threads')
const { createServer } = require('node:http')
const { Readable, Writable, Duplex } = require('node:stream')
const { createRequire } = require('node:module')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')

const hooks = new Map()
const options = {
  name: workerData.name,
  pluginName: 'whistle.' + workerData.name,
  config: {},
  baseDir: workerData.root
}
const load = async () => {
  const resolve = createRequire(join(workerData.root, 'package.json')).resolve
  const mod = await import(pathToFileURL(resolve(workerData.root)).href)
  const plugin = mod.default ?? mod
  if (typeof plugin.sniCallback === 'function') hooks.set('sni', plugin.sniCallback)
  const start = async (key, fn) => {
    if (typeof fn !== 'function') return
    const server = createServer()
    await fn(server, options)
    if (server.listenerCount(/^(ws|tunnel)/.test(key) ? 'connect' : 'request')) hooks.set(key, server)
  }
  await start('reqRules', plugin.pluginRulesServer ?? plugin.rulesServer ?? plugin.reqRulesServer)
  await start('resRules', plugin.resRulesServer)
  for (const key of ['reqRead', 'reqWrite', 'resRead', 'resWrite']) {
    await start(key, plugin[key] ?? plugin[key + 'Server'])
    for (const prefix of ['tunnel', 'ws']) {
      const hook = prefix + key[0].toUpperCase() + key.slice(1)
      await start(hook, plugin[hook] ?? plugin[hook + 'Server'])
    }
  }
  if (!hooks.size) throw new Error('未找到支持的插件接口')
  parentPort.postMessage([...hooks.keys()])
}
const handle = async ({ key, originalReq, originalRes, data }) => {
  const handler = hooks.get(key)
  const input = Readable.from(data?.length ? [Buffer.from(data)] : [], { objectMode: false })
  Object.assign(input, originalReq, { originalReq, originalRes, headers: { ...originalReq.headers } })
  if (key === 'sni') return handler(input, options)
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    const output = new Writable({
      write(chunk, _encoding, next) {
        size += chunk.length
        if (size > workerData.max) return next(new Error('插件输出过大'))
        chunks.push(Buffer.from(chunk))
        next()
      }
    })
    const headers = new Map()
    Object.assign(output, {
      originalReq,
      originalRes,
      setHeader(name, value) {
        headers.set(name.toLowerCase(), value)
        return this
      },
      getHeader(name) {
        return headers.get(name.toLowerCase())
      },
      writeHead(status) {
        this.statusCode = status
        return this
      }
    })
    input.on('error', reject)
    output.on('error', reject)
    output.once('finish', () => resolve(Buffer.concat(chunks)))
    handler.emit('request', input, output)
  })
}
// 双向管道复用同一次 connect 回调。WebSocket 插件处理解帧后的消息。
const stream = ({ key, originalReq }, channel) => {
  const ws = key.startsWith('ws')
  const mask = key.startsWith('wsReq')
  const frame = ws ? require(workerData.ws) : null
  const receiver = ws ? new frame.Receiver({ isServer: mask, maxPayload: workerData.max }) : null
  const send = (data, opcode) => {
    const chunk = Buffer.from(data)
    const bytes = ws
      ? Buffer.concat(frame.Sender.frame(chunk, { fin: true, opcode, mask, rsv1: false, readOnly: false }))
      : chunk
    channel.postMessage({ data: bytes })
  }
  let binary = false
  const socket = new Duplex({
    read() {},
    write(data, _encoding, done) {
      send(data, binary ? 2 : 1)
      done()
    },
    final(done) {
      channel.postMessage({ end: true })
      done()
    }
  })
  socket.headers = originalReq.headers
  const fail = () => {
    channel.postMessage({ error: true })
    socket.destroy()
  }
  socket.on('error', fail)
  socket.once('close', () => channel.close())
  if (ws) {
    const write = socket.write.bind(socket)
    socket.write = (data, opts, cb) => {
      if (opts && typeof opts === 'object') {
        binary = opts.binary ?? opts.opcode === 2
        return write(data, cb)
      }
      return write(data, opts, cb)
    }
    socket.writeText = (data) => socket.write(data, { binary: false })
    socket.writeBin = (data) => socket.write(data, { binary: true })
    receiver.on('error', fail)
    receiver.on('message', (data, bin) => {
      binary = bin
      socket.emit('data', data, { binary: bin, opcode: bin ? 2 : 1 })
    })
    receiver.on('ping', (data) => send(data, 9))
    receiver.on('pong', (data) => send(data, 10))
    receiver.on('conclude', (code, message) => {
      const data = code === 1005 ? Buffer.alloc(0) : Buffer.concat([Buffer.alloc(2), message])
      if (data.length) data.writeUInt16BE(code)
      send(data, 8)
    })
  }
  channel.on('close', () => {
    socket.destroy()
    receiver?.destroy()
  })
  channel.on('message', (packet) => {
    if (packet.end) {
      socket.push(null)
      return
    }
    const data = Buffer.from(packet.data)
    if (ws) receiver.write(data, () => channel.postMessage({ ack: true }))
    else {
      socket.push(data)
      channel.postMessage({ ack: true })
    }
  })
  hooks.get(key).emit('connect', { ...originalReq, originalReq }, socket, Buffer.alloc(0))
}
parentPort.on('message', async ({ channel, ...task }) => {
  if (task.stream) {
    try {
      stream(task, channel)
    } catch {
      channel.postMessage({ error: true })
      channel.close()
    }
    return
  }
  try {
    channel.postMessage({ ok: true, value: await handle(task) })
  } catch {
    channel.postMessage({ ok: false })
  } finally {
    channel.close()
  }
})
load().catch((error) => {
  throw error
})
