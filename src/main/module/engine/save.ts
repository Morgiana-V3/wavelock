/** 仅向用户选定的会话目录写入，原文模式不会影响请求历史、HAR 或 MCP 的脱敏策略。 */
import { lstat, mkdir, realpath, writeFile, rename, unlink, link } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { STATUS_CODES, type OutgoingHttpHeaders } from 'node:http'
import { PassThrough, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import { limit } from '@/config/limit'
import { privacy } from '@/main/module/capture'
import { decode } from './transform'
import type { Plan } from './match'

const overlaps = async (a: string, b: string) => {
  const [left, right] = await Promise.all([realpath(a), realpath(b)])
  const inside = (root: string, file: string) => {
    const name = relative(root, file)
    return !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep)
  }
  return inside(left, right) || inside(right, left)
}
const destination = async (root: string, rule: Plan['actions'][number], status?: number) => {
  const suffix = rule.rest.split(/[?#]/, 1)[0]
  const raw = rule.value.split(/[?#]/, 1)[0]
  const value = decodeURIComponent(
    suffix ? raw.replace(/[/\\]$/, '') + '/' + suffix.replace(/^[/\\]/, '') : raw
  )
  if (value.split(/[/\\]/).includes('..')) throw new Error('超出输出目录')
  const base = await realpath(root)
  if (/^[/\\]{2}/.test(value)) throw new Error('不支持网络目录')
  const path = resolve(base, value)
  const name = relative(base, path)
  if (isAbsolute(name) || name.startsWith('..')) throw new Error('超出输出目录')
  const parts = name ? name.split(sep) : []
  if (/[\\/]$/.test(value) || !name) parts.push('index.html')
  if (
    !parts.length ||
    parts.some((p) => /^[.]|[. ]$|[:*?"<>|\0-\x1f]|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p))
  )
    throw new Error('无效文件名')
  const file = parts.pop()!
  if (/\.(?:exe|dll|com|ps1|vbs|cmd|bat|scr|lnk|url|reg|msi|hta|js|mjs|cjs|wsf|sh)$/i.test(file))
    throw new Error('不保存可执行文件')
  let parent = base
  for (const part of parts) {
    parent = resolve(parent, part)
    await mkdir(parent).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'EEXIST') throw e
    })
    const stat = await lstat(parent)
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      relative(base, await realpath(parent)).startsWith('..')
    )
      throw new Error('目录无效')
  }
  return resolve(parent, status && status !== 200 ? file + '.' + status : file)
}

/** 强制写使用同目录临时文件替换，避免跟随已存在的符号链接或截断硬链接。 */
const saveFile = async (file: string, data: Buffer, force: boolean) => {
  const target = force ? file + '.' + randomUUID() + '.tmp' : file
  await writeFile(target, data, { flag: 'wx', mode: 0o600 })
  if (force)
    try {
      await rename(target, file)
    } finally {
      await unlink(target).catch(() => undefined)
    }
}

type Output = {
  root: string
  original: boolean
  active: boolean
  pending: Set<Promise<void>>
  reserved: number
  failed: number
}
const createOutput = (root: string, original = false): Output => ({
  root,
  original,
  active: true,
  pending: new Set(),
  reserved: 0,
  failed: 0
})
type Metadata = { rawHeaders?: string[]; httpVersion?: string; statusMessage?: string }
const originalHead = (
  url: URL,
  method: string,
  headers: OutgoingHttpHeaders,
  status?: number,
  meta?: Metadata
) => {
  const protocol = 'HTTP/' + (meta?.httpVersion ?? '1.1')
  const start = status
    ? protocol + ' ' + status + ' ' + (meta?.statusMessage || STATUS_CODES[status] || '')
    : method + ' ' + url.pathname + url.search + ' ' + protocol
  const names = new Map<string, string>()
  const raw = meta?.rawHeaders ?? []
  for (let i = 0; i < raw.length; i += 2) names.set(raw[i].toLowerCase(), raw[i])
  const lines = Object.entries(headers).flatMap(([name, value]) => {
    if (value == null || (!status && name.toLowerCase() === 'content-encoding')) return []
    return (Array.isArray(value) ? value : [value]).map(
      (v) => (names.get(name) ?? name) + ': ' + String(v).replace(/[\r\n]/g, ' ')
    )
  })
  return Buffer.from([start, ...lines, '', ''].join('\r\n'))
}

/** 原文通过旁路流写入临时文件，只有收到结束标志才发布文件，不受预览缓存大小约束。 */
const streamOriginal = (
  output: Output,
  ops: Plan['actions'],
  source: Readable | Buffer,
  header: Buffer,
  encoding: string,
  force: boolean,
  status?: number
) => {
  const blocked = new Set<PassThrough>()
  if (!Buffer.isBuffer(source)) source.pause()
  for (const op of ops) {
    const tap = new PassThrough()
    const drain = () => {
      if (blocked.delete(tap) && !blocked.size && !Buffer.isBuffer(source)) source.resume()
    }
    const push = (chunk: Buffer) => {
      if (!output.active) {
        tap.destroy()
        return
      }
      if (!tap.write(chunk) && !Buffer.isBuffer(source)) {
        blocked.add(tap)
        source.pause()
      }
    }
    const finish = () => tap.end()
    const stop = () => {
      if (!tap.writableEnded) tap.destroy()
    }
    tap.on('drain', drain)
    if (Buffer.isBuffer(source)) tap.end(source)
    else source.on('data', push).once('end', finish).once('close', stop)
    const save = async () => {
      const file = await destination(output.root, op, status)
      const temp = file + '.' + randomUUID() + '.tmp'
      try {
        const decode =
          encoding === 'gzip'
            ? createGunzip()
            : encoding === 'deflate'
              ? createInflate()
              : encoding === 'br'
                ? createBrotliDecompress()
                : new PassThrough()
        await pipeline(
          tap,
          decode,
          async function* (chunks) {
            if (op.type.endsWith('Raw')) yield header
            for await (const chunk of chunks) yield chunk
          },
          createWriteStream(temp, { flags: 'wx', mode: 0o600 })
        )
        if (!output.active) return
        if (force) await rename(temp, file)
        else await link(temp, file)
      } finally {
        await unlink(temp).catch(() => undefined)
      }
    }
    const task = save()
      .catch(() => {
        output.failed++
      })
      .finally(() => {
        if (!Buffer.isBuffer(source)) source.off('data', push).off('end', finish).off('close', stop)
        tap.destroy()
        drain()
        output.pending.delete(task)
      })
    output.pending.add(task)
  }
}
const record = (
  output: Output | undefined,
  plan: Plan,
  source: Readable | Buffer,
  url: URL,
  headers: OutgoingHttpHeaders,
  method: string,
  status?: number,
  meta?: Metadata
) => {
  if (!output?.active) return
  const key = status ? 'resWrite' : 'reqWrite'
  const hasBody = status
    ? method !== 'HEAD' && status >= 200 && ![204, 205, 304].includes(status)
    : !['GET', 'HEAD', 'OPTIONS', 'CONNECT'].includes(method)
  const ops = plan.actions.filter((op) => (hasBody && op.type === key) || op.type === key + 'Raw')
  if (!ops.length) return
  // 参考版本对请求和响应共用 forceReqWrite。
  const force = plan.flags('forceReqWrite')
  if (output.original) {
    const encoding = hasBody ? String(headers['content-encoding'] ?? '').toLowerCase() : ''
    return streamOriginal(
      output,
      ops,
      source,
      originalHead(url, method, headers, status, meta),
      encoding,
      force,
      status
    )
  }
  const fields = Object.fromEntries(
    Object.entries(headers)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, String(v)])
  )
  const type = fields['content-type'] ?? ''
  const chunks: Buffer[] = []
  let size = 0,
    closed = false
  const release = () => {
    output.reserved -= size
    size = 0
    chunks.length = 0
  }
  const push = (data: Buffer) => {
    if (closed) return
    if (
      !output.active ||
      size + data.length > limit.downloadBytes ||
      output.reserved + data.length > limit.downloadBytes * 2
    ) {
      closed = true
      release()
      output.failed++
      return
    }
    size += data.length
    output.reserved += data.length
    chunks.push(Buffer.from(data))
  }
  const save = async () => {
    const bytes = Buffer.concat(chunks)
    const binary = /^(?:image\/(?:jpeg|png|webp|gif)|application\/octet-stream)\b/i.test(type)
    if (/multipart\//i.test(type)) throw new Error('跳过多段表单')
    const body =
      binary || !bytes.length ? bytes : Buffer.from(privacy.getPreview(await decode(bytes, fields), type))
    const safe = privacy.getHeaders(fields)
    for (const field of ['transfer-encoding', 'connection', 'trailer', 'content-encoding', 'content-length'])
      delete safe[field]
    if (binary && fields['content-encoding']) safe['content-encoding'] = fields['content-encoding']
    safe['content-length'] = String(body.length)
    const address = new URL(privacy.maskAddress(url))
    const line = status
      ? 'HTTP/1.1 ' + status + ' ' + (STATUS_CODES[status] ?? '')
      : method + ' ' + address.pathname + address.search + ' HTTP/1.1'
    const head = [
      line,
      ...Object.entries(safe).map(([k, v]) => k + ': ' + v.replace(/[\r\n]/g, ' ')),
      '',
      ''
    ].join('\r\n')
    for (const op of ops) {
      try {
        const file = await destination(output.root, op, status)
        if (!output.active) return
        await saveFile(file, op.type.endsWith('Raw') ? Buffer.concat([Buffer.from(head), body]) : body, force)
      } catch {
        output.failed++
      }
    }
  }
  const end = () => {
    if (closed) return
    closed = true
    if (!output.active) return release()
    const task = save()
      .catch(() => {
        output.failed++
      })
      .finally(() => {
        release()
        output.pending.delete(task)
      })
    output.pending.add(task)
  }
  if (Buffer.isBuffer(source)) {
    push(source)
    end()
  } else {
    source.pause()
    source.on('data', push)
    source.once('end', end)
    source.once('close', () => {
      if (!closed) {
        closed = true
        release()
      }
    })
  }
}
export type { Output }
export { createOutput, record, overlaps }
