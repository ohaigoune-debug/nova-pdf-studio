/**
 * تحويل مخططات zod (كتالوج أدوات MCP) إلى JSON Schema يفهمه كل محرك.
 * مصدر واحد للأدوات: الكتالوج نفسه يخدم خادم MCP وكل المحركات.
 */
import { z } from 'zod'
import type { Caller } from '../policy/catalog.js'
import { TOOLS } from '../policy/catalog.js'
import type { ToolSpec } from './types.js'

type Json = Record<string, unknown>

export function toJsonSchema(s: z.ZodTypeAny, flavor: 'standard' | 'gemini' = 'standard'): Json {
  const d = s._def
  if (s instanceof z.ZodDefault) return { ...toJsonSchema(d.innerType, flavor), ...(flavor === 'standard' ? { default: d.defaultValue() } : {}) }
  if (s instanceof z.ZodOptional) return toJsonSchema(d.innerType, flavor)
  if (s instanceof z.ZodNullable) return { ...toJsonSchema(d.innerType, flavor), nullable: true }
  if (s instanceof z.ZodObject) {
    const shape = s.shape as Record<string, z.ZodTypeAny>
    const properties: Json = {}
    const required: string[] = []
    for (const [k, v] of Object.entries(shape)) {
      properties[k] = toJsonSchema(v, flavor)
      if (!v.isOptional()) required.push(k)
    }
    const out: Json = { type: 'object', properties }
    if (required.length) out.required = required
    if (flavor === 'standard') out.additionalProperties = false
    return out
  }
  if (s instanceof z.ZodArray) return { type: 'array', items: toJsonSchema(d.type, flavor) }
  if (s instanceof z.ZodEnum) return { type: 'string', enum: d.values }
  if (s instanceof z.ZodLiteral) return { type: typeof d.value, enum: [d.value] }
  if (s instanceof z.ZodRecord) return flavor === 'gemini' ? { type: 'object' } : { type: 'object', additionalProperties: toJsonSchema(d.valueType, flavor) }
  if (s instanceof z.ZodString) {
    const out: Json = { type: 'string' }
    for (const c of d.checks as { kind: string; value?: number }[]) {
      if (c.kind === 'max') out.maxLength = c.value
      if (c.kind === 'min') out.minLength = c.value
      if (c.kind === 'uuid' && flavor === 'standard') out.format = 'uuid'
      if (c.kind === 'datetime' && flavor === 'standard') out.format = 'date-time'
    }
    return flavor === 'gemini' ? { type: 'string' } : out
  }
  if (s instanceof z.ZodNumber) {
    const int = (d.checks as { kind: string }[]).some((c) => c.kind === 'int')
    return { type: int ? 'integer' : 'number' }
  }
  if (s instanceof z.ZodBoolean) return { type: 'boolean' }
  return { type: 'string' }
}

/** الأدوات التي يحق لهذا المستدعي رؤيتها — المحرك لا يرى أصلًا ما لا يحق له */
export function toolSpecsFor(caller: Caller, flavor: 'standard' | 'gemini' = 'standard', opts: { publicSurface?: boolean } = {}): ToolSpec[] {
  return TOOLS.filter((t) => (t.callers as readonly Caller[]).includes(caller) && !(opts.publicSurface && t.personal)).map((t) => ({
    name: t.name,
    description: t.description,
    parameters: toJsonSchema(t.input, flavor)
  }))
}
