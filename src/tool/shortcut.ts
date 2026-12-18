/** 独立网页和工作台共用的开发者工具快捷键。 */
type Key = {
  key: string
  control: boolean
  shift: boolean
  alt: boolean
  meta: boolean
}

const isDevToolsKey = ({ key, control, shift, alt, meta }: Key) => {
  if (alt || meta) return false
  if (!control && !shift) return key === 'F12'
  return control && shift && key.toLowerCase() === 'i'
}

export { isDevToolsKey }
