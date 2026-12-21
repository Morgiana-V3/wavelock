/** 规则列表与命中预览共用的可序列化字段。 */
export type NativeRow = {
  start: number
  end: number
  enabled: boolean
  raw: string
  patterns: string[]
  operators: string[]
  protocols: string[]
  filters: string[]
  props: string[]
  editable?: boolean
  inactive?: boolean
  unsupported?: string[]
}

export type NativeHit = {
  name: string
  raw: string
  pattern: string
  matcher: string
  port?: string
  url?: string
}

export type Inspection = {
  url: string
  method: string
  text?: string
}
