/** 同目录写入临时文件再替换，保证配置读取不到半成品。 */
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { getErrorCode } from './result'

/** 首次启动文件不存在时返回 undefined，损坏的文件交给调用方处理。 */
const readJson = async (path: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') return undefined
    throw error
  }
}

/** 写入独立的临时文件，失败后清理。 */
const writeJson = async (path: string, data: unknown) => {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600 })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true }).catch((error) =>
      console.warn('临时文件清理失败', getErrorCode(error))
    )
  }
}

export const file = { readJson, writeJson }
