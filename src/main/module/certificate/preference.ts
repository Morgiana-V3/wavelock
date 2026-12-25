/** 调试偏好和根证书独立存放。只恢复同一 Windows 用户、同一根证书下明确保存的选择。 */
import { rm } from 'node:fs/promises'
import { z } from 'zod'
import { file } from '@/main/lib/file'
import { getLocalProject, httpsCommand, type HttpsCommand } from '@/module/https'
import type { Vault } from './identity'

type Selection = Extract<HttpsCommand, { kind: 'enableHttps' }>
const schema = z.object({ running: z.boolean(), selection: httpsCommand })

const createPreference = (path: string, vault: Vault) => {
  const target = path + '.https'
  const read = async (fingerprint: string) => {
    const data = await file.readJson(target)
    if (data === undefined) return
    const encrypted = z.string().min(1).max(65536).parse(data)
    const { running, selection } = schema.parse(JSON.parse(vault.open(Buffer.from(encrypted, 'base64'))))
    if (selection.kind !== 'enableHttps' || !selection.remember || selection.clientTrust) return
    if (selection.fingerprint !== fingerprint) return
    return { running, selection }
  }
  const save = async (selection: Selection, running: boolean) => {
    if (!selection.remember || selection.clientTrust) return
    // 本地项目 URL 的路径、查询参数和片段可能携带凭据，只保存来源。
    const project = selection.project && getLocalProject(selection.project)?.origin
    const data = JSON.stringify({ running, selection: { ...selection, project } })
    await file.writeJson(target, vault.seal(data).toString('base64'))
  }
  return { read, save, clear: () => rm(target, { force: true }) }
}

export { createPreference, type Selection }
