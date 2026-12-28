/** 枚举局域网接口，只向用户明确选择的私网地址绑定临时服务。 */
import { networkInterfaces } from 'node:os'

const isPrivate = (address: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)

/** 手机通常连 Wi-Fi，这类网卡排在前面。en0 是 macOS 上的 Wi-Fi。 */
const isWireless = (name: string) => /wi-?fi|wlan|无线|^en0$/i.test(name)

/** 只提供已分配的 IPv4 私网地址，避免监听全部网卡。 */
const getAddresses = () =>
  Object.entries(networkInterfaces())
    .flatMap(([name, items]) =>
      (items ?? [])
        .filter((item) => item.family === 'IPv4' && !item.internal && isPrivate(item.address))
        .map((item) => ({ name, ip: item.address }))
    )
    .sort((a, b) => Number(isWireless(b.name)) - Number(isWireless(a.name)))

export { getAddresses }
