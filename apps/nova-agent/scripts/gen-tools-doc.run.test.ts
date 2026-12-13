import { it } from 'vitest'

it('generate docs/MCP_TOOLS.md', async () => {
  await import('./gen-tools-doc.js')
})
