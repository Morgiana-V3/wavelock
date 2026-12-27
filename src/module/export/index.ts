/** 只接收位置标识和文件名。目录和扩展名由主进程确定。 */
import { z } from 'zod'

const folders = {
  downloads: '下载',
  desktop: '桌面',
  documents: '文档',
  browse: '其他文件夹…'
} as const

const exportName = z
  .string()
  .trim()
  .min(1, '请输入文件名。')
  .max(100, '文件名最多 100 个字符。')
  .refine(
    (name) => !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !name.endsWith('.'),
    '文件名不能包含路径、特殊字符或以点号结尾。'
  )
  .refine(
    (name) => !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(name),
    '请换一个文件名。'
  )
const destinationSchema = z
  .object({
    folder: z.enum(Object.keys(folders) as (keyof typeof folders)[]),
    name: exportName
  })
  .strict()
type Destination = z.infer<typeof destinationSchema>
type ExportKind = 'requests' | 'rules' | 'certificate' | 'trace'

export type { Destination, ExportKind }
export { destinationSchema, exportName, folders }
