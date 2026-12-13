import { defineConfig } from 'vitest/config'

export default defineConfig({ test: { include: ['scripts/gen-tools-doc.run.test.ts'] } })
