/** 导出仅能新建固定类型的文件，其他目录必须由用户在系统选择器中指定。 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { destinationSchema, type Destination } from '@/module/export'
import { getErrorCode, problem } from './result'

type ExportFile = (destination: Destination, content: string | Buffer, format?: 'rules') => Promise<void>
type SelectFolder = (folder: Destination['folder']) => Promise<string | undefined>

const createExporter =
  (selectFolder: SelectFolder): ExportFile =>
  async (destination, content, format) => {
    const result = destinationSchema.safeParse(destination)
    if (!result.success) throw problem('EXPORT_NAME', '请检查文件名和保存位置。')

    const { name, folder } = result.data
    const directory = await selectFolder(folder)
    if (!directory) throw problem('EXPORT_CANCELLED', '已取消选择文件夹。')

    const extension = typeof content !== 'string' ? '.cer' : format === 'rules' ? '.txt' : '.json'
    try {
      await writeFile(join(directory, name + extension), content, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (getErrorCode(error) === 'EEXIST') throw problem('EXPORT_EXISTS', '文件已存在，请换个名称。')
      throw problem('EXPORT_WRITE', '无法写入该文件夹，请更换保存位置。')
    }
  }

/** 导出文件夹时只确定位置，由调用方新建。 */
const createFolderPicker = (selectFolder: SelectFolder) => async (destination: Destination) => {
  const result = destinationSchema.safeParse(destination)
  if (!result.success) throw problem('EXPORT_NAME', '请检查文件名和保存位置。')
  const directory = await selectFolder(result.data.folder)
  if (!directory) throw problem('EXPORT_CANCELLED', '已取消选择文件夹。')
  return join(directory, result.data.name)
}

export type { ExportFile }
export { createExporter, createFolderPicker }
