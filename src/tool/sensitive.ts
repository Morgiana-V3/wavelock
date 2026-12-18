/** 记录预览和可编辑字段共用同一组敏感名称。 */
const privateName =
  /auth|cookie|token|pass(w(or)?d)?|secret|session|api[-_]?key|access[-_]?key|credential|verify|phone|mobile|id[-_]?card|(^|[-_])(?:code|key|sign|otp|pin|sid|jwt|ticket)($|[-_])/i

const hidden = '[已隐藏]'
export { privateName, hidden }
