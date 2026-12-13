/**
 * سجل الاستهلاك والتكلفة في القاعدة (ai_usage لكل يوم ومحرك، بتوقيت الجزائر).
 * المحرك يقرأ المبالغ بشكل متزامن، لذلك نحتفظ بنسخة في الذاكرة تُحدَّث من القاعدة قبل كل رسالة
 * (refresh)، وكل تسجيل يُكتب في القاعدة فورًا ويُضاف للنسخة.
 */
import type { Db } from '../db/index.js'
import type { Ledger } from './engine.js'

export class DbLedger implements Ledger {
  private day = new Map<string, number>()
  private month = new Map<string, number>()
  private pending: Promise<unknown>[] = []
  constructor(private readonly db: Db) {}

  async refresh(): Promise<void> {
    await Promise.allSettled(this.pending)
    this.pending = []
    const today = `(now() AT TIME ZONE 'Africa/Algiers')::date`
    const d = (await this.db.query<{ provider: string; c: string }>(`SELECT provider, sum(cost_usd)::text c FROM ai_usage WHERE day = ${today} GROUP BY 1`)).rows
    const m = (await this.db.query<{ provider: string; c: string }>(`SELECT provider, sum(cost_usd)::text c FROM ai_usage WHERE day >= date_trunc('month', ${today})::date GROUP BY 1`)).rows
    this.day = new Map(d.map((r) => [r.provider, Number(r.c)]))
    this.month = new Map(m.map((r) => [r.provider, Number(r.c)]))
  }

  spentUsd(scope: 'day' | 'month', providerId?: string): number {
    const map = scope === 'day' ? this.day : this.month
    if (providerId) return map.get(providerId) ?? 0
    let s = 0
    for (const v of map.values()) s += v
    return s
  }

  record(providerId: string, inputTokens: number, outputTokens: number, costUsd: number): void {
    this.day.set(providerId, (this.day.get(providerId) ?? 0) + costUsd)
    this.month.set(providerId, (this.month.get(providerId) ?? 0) + costUsd)
    this.pending.push(
      this.db
        .query(
          `INSERT INTO ai_usage (day, provider, calls, tokens_in, tokens_out, cost_usd) VALUES ((now() AT TIME ZONE 'Africa/Algiers')::date, $1, 1, $2, $3, $4)
           ON CONFLICT (day, provider) DO UPDATE SET calls=ai_usage.calls+1, tokens_in=ai_usage.tokens_in+$2, tokens_out=ai_usage.tokens_out+$3, cost_usd=ai_usage.cost_usd+$4`,
          [providerId, inputTokens, outputTokens, costUsd]
        )
        .catch((e) => console.error('[ledger]', (e as Error).message))
    )
  }
}
