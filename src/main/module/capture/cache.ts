/** 大正文仅在本次会话中可读。磁盘只存认证加密后的内容，密钥留在内存，清空时同步撤销。 */
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { unlinkSync } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { limit } from '@/config/limit'
import type { PreviewSource } from '@/type/traffic'

type Stored = {
  bytes: number
  load: () => Promise<PreviewSource>
  remove: () => void
}
const persist = (value: string, isImage: boolean, folder: string): Stored => {
  const path = join(folder, 'wavelock-body-' + randomUUID() + '.tmp')
  const key = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = cipher.update(value, 'utf8')
  cipher.final()
  const tag = cipher.getAuthTag()
  let removed = false
  let owned = false
  const cleanup = () => {
    if (!owned) return
    try {
      unlinkSync(path)
    } catch {
      /* 系统可能已经清理临时文件 */
    }
    owned = false
  }
  const write = async (data: Buffer) => {
    const file = await open(path, 'wx', 0o600)
    try {
      if (!removed) await file.writeFile(data)
    } finally {
      await file.close()
      owned = true
      if (removed) cleanup()
    }
    return true
  }
  const ready = write(encrypted).catch(() => {
    cleanup()
    return false
  })
  return {
    bytes: encrypted.length,
    load: async () => {
      if (removed) return { reason: 'evicted' }
      if (!(await ready)) return { reason: 'storage' }
      try {
        const input = await readFile(path)
        if (removed) return { reason: 'evicted' }
        const decipher = createDecipheriv('aes-256-gcm', key, iv)
        decipher.setAuthTag(tag)
        const bytes = decipher.update(input)
        decipher.final()
        const decoded = bytes.toString('utf8')
        return isImage ? { image: decoded } : decoded
      } catch {
        return { reason: removed ? 'evicted' : 'storage' }
      }
    },
    remove: () => {
      removed = true
      key.fill(0)
      cleanup()
    }
  }
}

const createBodyCache = (folder = tmpdir(), budget: number = limit.previewBudget) => {
  const entries = new Map<string, Stored>()
  let used = 0
  const remove = (key: string) => {
    const item = entries.get(key)
    if (!item) return
    entries.delete(key)
    used -= item.bytes
    item.remove()
  }
  const store = (key: string, body: PreviewSource) => {
    remove(key)
    const value = typeof body === 'string' ? body : 'image' in body ? body.image : ''
    if (Buffer.byteLength(value) <= limit.inlineBytes) return false
    const record = persist(value, typeof body !== 'string', folder)
    entries.set(key, record)
    used += record.bytes
    while (used > budget) {
      const oldest = entries.keys().next().value
      if (!oldest) break
      remove(oldest)
    }
    return true
  }
  const load = async (key: string): Promise<PreviewSource> =>
    entries.get(key)?.load() ?? { reason: 'evicted' }
  return { store, remove, load }
}
export { createBodyCache }
