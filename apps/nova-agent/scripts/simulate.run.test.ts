import { it } from 'vitest'

it('simulate 1000 messages/day', async () => {
  const m = await import('./simulate.js')
  await m.run()
}, 120_000)
