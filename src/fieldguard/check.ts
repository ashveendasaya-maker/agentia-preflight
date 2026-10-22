import type {FieldRef} from './references.js'
import {type FieldProfile, type FieldProfiler, isSystemField} from './profile.js'
import type {SfField} from '../lib/sf.js'

export type FieldVerdict = 'dead' | 'healthy' | 'low' | 'missing' | 'stale' | 'no-data' | 'unprofiled'

export type FieldAssessment = {
  field: string
  object: string
  profile?: FieldProfile
  /** Every place in the change that references this field. */
  refs: FieldRef[]
  suggestion?: {field: string; label: string; lastSetAt?: string; populatedPct: number}
  verdict: FieldVerdict
}

export type Thresholds = {
  /** Below this populated share (%) a field counts as dead. */
  deadPct: number
  /** Below this share (%) a field counts as sparsely used. */
  lowPct: number
  /** No record with a value modified in this many days counts as stale. */
  staleDays: number
}

export const DEFAULT_THRESHOLDS: Thresholds = {deadPct: 1, lowPct: 5, staleDays: 365}

const STOP_WORDS = new Set(['c', 'is', 'has', 'flag', 'the', 'of', 'field'])

function tokens(text: string): Set<string> {
  return new Set(
    text
      .replace(/__c$/i, '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t && !STOP_WORDS.has(t)),
  )
}

/** Token overlap between two fields' API names and labels, 0–1. */
export function similarity(a: Pick<SfField, 'label' | 'name'>, b: Pick<SfField, 'label' | 'name'>): number {
  const ta = new Set([...tokens(a.name), ...tokens(a.label)])
  const tb = new Set([...tokens(b.name), ...tokens(b.label)])
  if (ta.size === 0 || tb.size === 0) return 0
  let shared = 0
  for (const t of ta) if (tb.has(t)) shared++
  return shared / Math.min(ta.size, tb.size)
}

const COMPATIBLE_TYPES: Record<string, string[]> = {
  boolean: ['boolean'],
  date: ['date', 'datetime'],
  datetime: ['datetime', 'date'],
  double: ['double', 'currency', 'percent', 'int'],
  currency: ['currency', 'double'],
  email: ['email', 'string'],
  picklist: ['picklist', 'string'],
  string: ['string', 'picklist', 'textarea', 'email', 'phone', 'url'],
  textarea: ['textarea', 'string'],
}

function compatible(a: string, b: string): boolean {
  return (COMPATIBLE_TYPES[a] ?? [a]).includes(b)
}

export function verdictFor(profile: FieldProfile, thresholds: Thresholds, now = Date.now()): FieldVerdict {
  if (profile.total === 0) return 'no-data'
  if (profile.populatedPct < thresholds.deadPct) return 'dead'
  if (profile.lastSetAt && now - Date.parse(profile.lastSetAt) > thresholds.staleDays * 86_400_000) return 'stale'
  if (profile.populatedPct < thresholds.lowPct) return 'low'
  return 'healthy'
}

/** Finds a similarly named, type-compatible field on the same object that real data actually uses. */
export async function suggestReplacement(
  profiler: FieldProfiler,
  object: string,
  dead: SfField,
  thresholds: Thresholds,
): Promise<FieldAssessment['suggestion']> {
  const describe = await profiler.describe(object)
  if (!describe) return undefined
  const candidates = describe.fields
    .filter((f) => f.name !== dead.name && compatible(dead.type, f.type))
    .map((f) => ({f, score: similarity(dead, f)}))
    .filter((c) => c.score >= 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
  let best: FieldAssessment['suggestion']
  for (const {f} of candidates) {
    const profile = await profiler.profile(object, f.name)
    if (!profile || verdictFor(profile, thresholds) !== 'healthy') continue
    if (!best || profile.populatedPct > best.populatedPct) {
      best = {field: profile.field, label: profile.label, lastSetAt: profile.lastSetAt, populatedPct: profile.populatedPct}
    }
  }
  return best
}

/**
 * Profiles every field the change references and classifies it. Writes are profiled too (writing a dead field
 * is how it comes back to life), but only reads and filters on dead fields are treated as risky by the caller.
 */
export async function assessFields(profiler: FieldProfiler, refs: FieldRef[], thresholds = DEFAULT_THRESHOLDS): Promise<FieldAssessment[]> {
  const groups = new Map<string, FieldRef[]>()
  for (const ref of refs) {
    if (isSystemField(ref.field)) continue
    const key = `${ref.object}.${ref.field}`.toLowerCase()
    groups.set(key, [...(groups.get(key) ?? []), ref])
  }
  const assessments: FieldAssessment[] = []
  for (const group of groups.values()) {
    const {object, field} = group[0]
    const describe = await profiler.describe(object)
    const meta = describe?.fields.find((f) => f.name.toLowerCase() === field.toLowerCase())
    if (!describe || !meta) {
      assessments.push({field, object, refs: group, verdict: 'missing'})
      continue
    }
    const profile = await profiler.profile(object, meta.name)
    if (!profile) {
      assessments.push({field: meta.name, object: describe.name, refs: group, verdict: 'unprofiled'})
      continue
    }
    const verdict = verdictFor(profile, thresholds)
    const assessment: FieldAssessment = {field: meta.name, object: describe.name, profile, refs: group, verdict}
    if (verdict === 'dead' || verdict === 'stale') {
      assessment.suggestion = await suggestReplacement(profiler, describe.name, meta, thresholds)
    }
    assessments.push(assessment)
  }
  return assessments
}
