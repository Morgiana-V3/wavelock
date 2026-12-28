/** 手机地址栏下拉列表里网址的显示方式。 */

/** 超长时省略中间，保留开头的域名和末尾的参数，两者最能区分网址。 */
const shortenUrl = (url: string, max: number) => {
  if (url.length <= max) return url
  const tail = Math.floor(max / 3)
  return url.slice(0, max - tail - 1) + '…' + url.slice(-tail)
}

/** 拆出域名单独突出，其余部分弱化。 */
const splitUrl = (url: string) => {
  const host = /^[a-z][\w+.-]*:\/\/([^/?#]+)/i.exec(url)?.[1] ?? ''
  if (!host) return { before: '', host: url, after: '' }
  const start = url.indexOf(host)
  return { before: url.slice(0, start), host, after: url.slice(start + host.length) }
}

export { shortenUrl, splitUrl }
