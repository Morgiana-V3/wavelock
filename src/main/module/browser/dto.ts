/** 在调试协议边界只接收实际用到的事件字段。 */
import { z } from 'zod'

const headers = z.record(z.string(), z.string())

const pausedSchema = z.object({
  requestId: z.string(),
  networkId: z.string().optional(),
  resourceType: z.string(),
  request: z.object({
    url: z.string(),
    method: z.string(),
    headers,
    hasPostData: z.boolean().optional(),
    postData: z.string().optional()
  })
})

const responseSchema = z.object({
  status: z.number(),
  headers,
  mimeType: z.string().default('')
})

const networkSchema = z.object({
  requestId: z.string(),
  redirectResponse: responseSchema.optional(),
  response: responseSchema.optional(),
  encodedDataLength: z.number().optional(),
  errorText: z.string().optional()
})

const bodySchema = z.object({ body: z.string(), base64Encoded: z.boolean() })

export type Paused = z.infer<typeof pausedSchema>
export type ResponseInfo = z.infer<typeof responseSchema>
export { pausedSchema, networkSchema, bodySchema }
