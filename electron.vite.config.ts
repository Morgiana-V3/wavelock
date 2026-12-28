/** 桌面端与 MCP 使用独立入口，主进程内联依赖，便携版无需安装 Node。 */
import { resolve } from 'node:path'
import { copyFileSync } from 'node:fs'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'electron-vite'

import { buildSystemProxy } from './script/build-system'
import { pageClient } from './script/page-client'

const alias = { '@': resolve('src') }

const createConfig = (name: 'main' | 'preload') => ({
  resolve: { alias },
  define:
    name === 'main'
      ? {
          'process.env.WS_NO_BUFFER_UTIL': '"1"',
          'process.env.WS_NO_UTF_8_VALIDATE': '"1"'
        }
      : undefined,
  build: {
    externalizeDeps: false,
    lib: {
      entry:
        name === 'main'
          ? {
              index: resolve('src/main/index.ts'),
              mcp: resolve('src/mcp/index.ts'),
              'system-proxy': resolve('src/system-proxy/index.ts')
            }
          : resolve('src/preload/index.ts'),
      formats: ['cjs' as const]
    },
    rollupOptions: {
      // 开发时让 Node 加载 ws，避免 Vite 把可选的原生依赖变成启动错误。
      external: name === 'main' && process.env.NODE_ENV === 'development' ? ['ws'] : [],
      output: { entryFileNames: '[name].js' }
    }
  }
})

export default defineConfig({
  main: {
    ...createConfig('main'),
    plugins: [
      pageClient(),
      {
        name: 'wavelock-main-resources',
        writeBundle(options) {
          copyFileSync(
            resolve('src/main/module/engine/weinre-worker.cjs'),
            resolve(options.dir ?? 'out/main', 'weinre-worker.cjs')
          )
          if (process.platform === 'win32') buildSystemProxy(options.dir ?? 'out/main')
        }
      }
    ]
  },
  preload: createConfig('preload'),
  renderer: {
    root: resolve('src/renderer'),
    resolve: { alias },
    plugins: [vue()],
    css: {
      preprocessorOptions: {
        less: { additionalData: "@import (reference) '@/renderer/style/mixin.less';\n" }
      }
    },
    server: { host: '127.0.0.1' },
    build: { rollupOptions: { input: resolve('src/renderer/index.html') } }
  }
})
