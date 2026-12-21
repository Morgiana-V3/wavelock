/** 独立的回环参考进程，仅测试显式指定的版本，不读取用户规则。 */
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'

const reference = createRequire(join(process.env.WAVELOCK_WHISTLE_REF, 'reference.cjs'))
if (reference('whistle/package.json').version !== '2.9.85') throw new Error('参考版本应为 2.9.85')
process.on('disconnect', () => process.exit())
process.once('message', async ({ home, rules, capture }) => {
  process.env.WHISTLE_PATH = home
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  reference('whistle')(
    {
      server,
      port,
      host: '127.0.0.1',
      baseDir: home,
      storage: 'fixture',
      mode: 'pureProxy|noPlugin|noUpdate' + (capture ? '|capture' : ''),
      rules
    },
    () => process.send(capture ? { port, ca: reference('whistle/lib/https/ca').getRootCA().cert } : port)
  )
})
