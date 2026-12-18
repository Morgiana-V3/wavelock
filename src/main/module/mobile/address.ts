/** 枚举局域网接口，只向用户明确选择的私网地址绑定临时服务。 */
import { networkInterfaces } from 'node:os'

const isPrivate = (address: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)

/** 只提供已分配的 IPv4 私网地址，避免监听全部网卡。 */
const getAddresses = () =>
  Object.entries(networkInterfaces()).flatMap(([name, items]) =>
    (items ?? [])
      .filter((item) => item.family === 'IPv4' && !item.internal && isPrivate(item.address))
      .map((item) => ({ name, ip: item.address }))
  )

export { getAddresses }
