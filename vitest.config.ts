import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

import { pageClient } from './script/page-client'

export default defineConfig({
  plugins: [pageClient()],
  resolve: { alias: { '@': resolve('src') } },
  test: { include: ['test/**/*.test.ts'] }
})
