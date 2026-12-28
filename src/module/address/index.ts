/** 用户手动输入的网址，主进程和界面共用同一套补全规则。 */

/** 省略协议时，本机和 IP 地址用 http，其他用 https。 */
const completeUrl = (text: string) =>
  /^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d)/.test(text)
    ? text
    : (/^(localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(\/|$)/i.test(text) ? 'http://' : 'https://') + text

export { completeUrl }
