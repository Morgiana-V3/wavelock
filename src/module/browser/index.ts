/** 调试浏览器可以换用的本机浏览器，都使用 Chromium 内核。 */
const browserIds = ['chrome', 'edge', 'brave', 'vivaldi', 'opera'] as const
type BrowserId = (typeof browserIds)[number]

export type { BrowserId }
export { browserIds }
