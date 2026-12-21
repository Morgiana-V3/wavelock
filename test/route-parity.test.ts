/** Whistle 2.9.85 离线对照。只比较匹配阶段的 URL 和主机映射，不依赖外部引擎。 */
import { it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createEngine } from '@/main/module/engine'

type Fixture = [text: string, address: string, target: string, method?: string]
const examples: Fixture[] = [
  [
    'app.test/comm-htdocs 192.0.2.17/comm-htdocs\napp.test 127.0.0.1:8099 enable://proxyHost',
    'comm-htdocs/js/a.js?v=2',
    'https://192.0.2.17/comm-htdocs/js/a.js?v=2'
  ],
  [
    'app.test/comm-htdocs 192.0.2.17/comm-htdocs',
    'http://app.test/comm-htdocs',
    'http://192.0.2.17/comm-htdocs'
  ],
  [
    'app.test/act/index.html?ingame=1 127.0.0.1:8055/index.html enable://proxyHost',
    'act/index.html?ingame=1',
    'https://127.0.0.1:8055/index.html'
  ],
  ['192.0.2.17 app.test enable://proxyHost\n192.0.2.17 app.test', 'login', 'host://192.0.2.17'],
  ['app.test 127.0.0.1:8080', 'api?a=1', 'host://127.0.0.1:8080'],
  ['127.0.0.1:8080 app.test', 'api', 'host://127.0.0.1:8080'],
  ['app.test 127.0.0.1:8080 excludeFilter://*/shared/*', 'shared/index.js', '-'],
  ['app.test 127.0.0.1:8080 excludeFilter://*/shared/*', 'api/shared/index.js', 'host://127.0.0.1:8080'],
  ['app.test 127.0.0.1:8080 excludeFilter://comm-htdocs', 'comm-htdocs/item', 'host://127.0.0.1:8080'],
  ['wss://app.test ws://127.0.0.1:8080', 'wss://app.test/?token=demo', 'ws://127.0.0.1:8080/?token=demo'],
  ['wss://https://app.test wss://127.0.0.1:8080', 'wss://app.test/', '-'],
  ['app.test/api/ http://localhost:8080/mock/', 'api/user?a=1', 'http://localhost:8080/mock/user?a=1'],
  ['app.test/api http://localhost:8080/mock', 'apix', '-'],
  ['$app.test/api 127.0.0.1:8080', 'api?a=1', 'host://127.0.0.1:8080'],
  ['app.test/api?a=1 127.0.0.1:8080', 'api?a=1&b=2', 'host://127.0.0.1:8080'],
  ['app.test/api 127.0.0.1:8080', 'API/user', '-'],
  ['^app.test/api/* http://localhost:8080/$1', 'api/one/two?x=1', 'http://localhost:8080/one'],
  ['^app.test/api/** http://localhost:8080/$1', 'api/one/two?x=1', 'http://localhost:8080/one/two'],
  ['/app.test\\/a\\/(.*)/ http://localhost:8080/$1', 'a/x?y=1', 'http://localhost:8080/x?y=1'],
  ['*.test 127.0.0.1:8080', 'https://foo.app.test/', '-'],
  ['**.app.test 127.0.0.1:8080', 'https://app.test/', '-'],
  ['***.app.test 127.0.0.1:8080', 'https://app.test/', 'host://127.0.0.1:8080'],
  ['app.test 127.0.0.1:8080 includeFilter://m:POST', 'a', 'host://127.0.0.1:8080', 'POST'],
  ['app.test 127.0.0.1:8080 includeFilter://m:GET|POST', 'a', '-', 'POST'],
  ['app.test 127.0.0.1:1\napp.test 127.0.0.1:2 lineProps://important', 'a', 'host://127.0.0.1:2'],
  ['app.test //other.test', 'api?x=1', 'https://other.test/api?x=1'],
  ['app.test 127.0.0.1:8080\napp.test skip://host', 'a', '-'],
  ['app.test http://localhost:8080/mock?new=1', 'api?x=1', 'http://localhost:8080/mock/api?new=1&x=1'],
  [
    'app.test 127.0.0.1:1\napp.test/api 127.0.0.1:2\napp.test skip://operation=127.0.0.1:1',
    'api',
    'host://127.0.0.1:2'
  ],
  [
    'app.test 127.0.0.1:1\napp.test/api 127.0.0.1:2\napp.test skip://pattern=app.test',
    'api',
    'host://127.0.0.1:2'
  ],
  [
    'app.test 127.0.0.1:1\napp.test/api 127.0.0.1:2\napp.test skip://pattern=app.test includeFilter://m:POST',
    'api',
    'host://127.0.0.1:1'
  ],
  ['app.test 127.0.0.1:1\napp.test ignore://*|-host', 'api', 'host://127.0.0.1:1'],
  ['app.test 127.0.0.1:1\napp.test ignore://proxy&host', 'api', '-'],
  ['app.test/api?a=1 http://backend.test/other?d=4', 'api?a=1&b=2', 'http://backend.test/other?d=4&b=2'],
  ['app.test/api?a=1 http://backend.test/other', 'api?a=1', 'http://backend.test/other'],
  ['$app.test/api?a=1 http://backend.test/other', 'api?a=1&b=2', '-'],
  ['app.test //backend.test/path', 'ws://app.test/api?x=1', 'ws://backend.test/path/api?x=1'],
  ['app.test //backend.test/path', 'wss://app.test/api?x=1', 'wss://backend.test/path/api?x=1'],
  ['app.test //backend.test/path', 'http://app.test/api?x=1', 'http://backend.test/path/api?x=1'],
  ['/app.test\\/api/ http://backend.test/new', 'api/user?x=1', 'http://backend.test/new'],
  ['^app.test/api/*** http://backend.test/$1', 'api/user/data?x=1', 'http://backend.test/user/data?x=1'],
  ['app.test 127.0.0.1:1 includeFilter://m:/GET|POST/', 'api', 'host://127.0.0.1:1', 'POST'],
  ['app.test 127.0.0.1:1 includeFilter://m:GET includeFilter://m:POST', 'api', 'host://127.0.0.1:1', 'POST'],
  ['app.test/a 127.0.0.1:1 includeFilter://m:get', 'a', 'host://127.0.0.1:1']
]

const engine = createEngine()
// 指定独立参考目录时额外核对基准，应用和日常测试都不加载 Whistle。
if (process.env.WAVELOCK_WHISTLE_REF) {
  it('在独立进程核对所有参考结果', () => {
    const script = fileURLToPath(new URL('./reference.mjs', import.meta.url))
    const results = execFileSync(process.execPath, [script], {
      input: JSON.stringify(examples),
      encoding: 'utf8',
      timeout: 10000,
      windowsHide: true
    })
    expect(JSON.parse(results)).toEqual(examples.map(([, , expected]) => expected))
  }, 12000)
}
it.each(examples)('规则 %s 匹配 %s 得到 %s', async (text, address, target, method = 'GET') => {
  const url = address.includes('://') ? address : 'https://app.test/' + address
  const hits = await engine.inspect({ url, method, text })
  const result = hits.find((hit) => hit.name === 'rule' || hit.name === 'host')
  const actual = result?.url ?? (result ? result.matcher + (result.port ? ':' + result.port : '') : '-')
  expect(actual).toBe(target)
})
