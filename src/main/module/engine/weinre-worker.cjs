/** 每个检查窗口独立运行一个 Weinre 服务。客户端与目标页使用不同的随机凭据。 */
const { parentPort, workerData } = require('node:worker_threads')
const { createServer } = require('node:http')
const weinre = require('weinre2').run({ readTimeout: 5, deathTimeout: 15, debug: false, verbose: false })
const server = createServer((req, res) => {
  const token = req.headers['x-wavelock-view']
  const target = /^\/ws\/target(?:\/[\w.-]*)?(?:\?.*)?$|^\/target\/target-script-min\.js$/.test(req.url)
  if (token !== (target ? workerData.target : workerData.client)) {
    res.writeHead(403).end()
    return
  }
  delete req.headers['x-wavelock-view']
  weinre(req, res)
})
server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port))
