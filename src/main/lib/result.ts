/** 集中处理对外错误，拒绝把第三方异常和请求参数透传到工作台。 */
import type { Result } from '@/type/result'

/** 标记可以展示给用户的错误。 */
const problem = (code: string, message: string) => Object.assign(new Error(message), { code, isPublic: true })

/** 按动作包装成功和失败结果。 */
const reply = async <T>(name: string, action: () => T | Promise<T>): Promise<Result<T>> => {
  try {
    return { success: true, data: await action() }
  } catch (error) {
    if (error instanceof Error && 'isPublic' in error && error.isPublic && 'code' in error) {
      return { success: false, code: String(error.code), message: error.message }
    }
    console.error('桌面动作失败', name, getErrorCode(error))
    return { success: false, code: 'INTERNAL_ERROR', message: '操作未完成，请检查连接和本机文件权限。' }
  }
}

/** 只记录错误分类，底层异常可能带有调试地址或正文。 */
const getErrorCode = (error: unknown) => {
  if (error instanceof Error && 'code' in error) return String(error.code)
  if (error instanceof Error) return error.name
  return 'UNKNOWN'
}

/** TLS 校验的缺失签发链错误可能不含 CERT 字样。 */
const isCertificateError = (code: string) =>
  code.includes('CERT') ||
  code.includes('SELF_SIGNED') ||
  code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
  code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'

export { problem, reply, getErrorCode, isCertificateError }
