/** 压缩注入页面的脚本。规则注入的脚本还要压成一行，避免页面自身报错的行号后移。 */
import { readFile } from 'node:fs/promises'
import { transformWithEsbuild } from 'vite'

export const pageClient = () => ({
  name: 'wavelock-page-client',
  enforce: 'pre' as const,
  async load(id: string) {
    const [file, query] = id.split('?')
    if (query !== 'raw' || !/\/(?:engine\/page-client|trace\/probe)\.js$/.test(file)) return
    const { code } = await transformWithEsbuild(await readFile(file, 'utf8'), file, {
      minify: true,
      sourcemap: false,
      // 网页可能是 GBK 等编码，也可能在旧版 WebView 里打开。
      charset: 'ascii',
      target: 'es2017',
      // 模板字符串会把 \n 还原成真正的换行。
      supported: { 'template-literal': false }
    })
    return 'export default ' + JSON.stringify(code.trim())
  }
})
