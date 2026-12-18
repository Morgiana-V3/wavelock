import { join } from 'node:path'

export const runtime = {
  /** 仅开发模式使用 Vite 页面 */
  rendererUrl: process.env.ELECTRON_RENDERER_URL,
  rendererFile: join(__dirname, '../renderer/index.html'),
  preload: join(__dirname, '../preload/index.js'),
  loopback: '127.0.0.1'
}
