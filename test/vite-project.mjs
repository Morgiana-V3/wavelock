/** 临时 Vite 开发项目，验证 HTTPS 地址能保持安全上下文和 WebSocket 热更新。 */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from 'vite'

const createViteProject = async (directory, server) => {
  const root = join(directory, 'web')
  await mkdir(root)
  const styles = join(root, 'style.css')
  await writeFile(styles, 'body { color: rgb(10, 20, 30); }')
  await writeFile(
    join(root, 'index.html'),
    '<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head><body>WAVELOCK</body></html>'
  )
  const vite = await createServer({
    configFile: false,
    root,
    logLevel: 'error',
    server: { middlewareMode: true, hmr: { server }, watch: { usePolling: true, interval: 80 } },
    optimizeDeps: { noDiscovery: true, include: [] }
  })
  const check = async (page, url) => {
    const output = []
    page.on('console', (entry) => output.push(entry.text().slice(0, 160)))
    try {
      const ready = page.waitForEvent('console', {
        predicate: (entry) => entry.text().includes('[vite] connected.')
      })
      await Promise.all([ready, page.goto(url + '/start')])
      assert.equal(page.url(), url + '/')
      assert(await page.evaluate(() => window.isSecureContext))
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).color), 'rgb(10, 20, 30)')
      await page.evaluate(() => {
        document.body.dataset.active = 'true'
      })
      await writeFile(styles, 'body { color: rgb(20, 30, 40); }')
      await page.waitForFunction(() => getComputedStyle(document.body).color === 'rgb(20, 30, 40)')
      assert.equal(await page.evaluate(() => document.body.dataset.active), 'true')
      console.log('本地 HTTPS 项目通过 Vite 页面、同源重定向和 WebSocket 样式热更新实测。')
    } catch (error) {
      console.log('Vite 测试页面', output)
      throw error
    }
  }
  return { serve: vite.middlewares, check, close: () => vite.close() }
}
export { createViteProject }
