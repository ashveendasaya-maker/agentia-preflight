import fs from 'node:fs'
import path from 'node:path'

import type {AgentiaPluginHost} from '@copado/agentia-plugin-sdk'

import {DEFAULT_THRESHOLDS, type Thresholds} from '../fieldguard/check.js'
import {FieldProfiler} from '../fieldguard/profile.js'
import {ensureIgnoredDir} from '../lib/git.js'
import type {SfClient} from '../lib/sf.js'
import {type CheckName, type CheckResult, type Finding, type PreflightContext, type PreflightResult, type RiskLevel} from '../lib/types.js'
import {analyzeChanges} from './changes.js'
import {dependencyCheck} from './checks/dependencies.js'
import {fieldUsageCheck} from './checks/field-usage.js'
import {historyCheck} from './checks/history.js'
import {qualityGateCheck} from './checks/quality-gates.js'
import type {Check} from './checks/types.js'

const CHECKS: Record<CheckName, {check: Check; prefix: string}> = {
  dependencies: {check: dependencyCheck, prefix: 'DEP'},
  'quality-gates': {check: qualityGateCheck, prefix: 'QG'},
  history: {check: historyCheck, prefix: 'HIS'},
  'field-usage': {check: fieldUsageCheck, prefix: 'FG'},
}

export type EngineOptions = {
  cacheMinutes?: number
  checks: CheckName[]
  context: PreflightContext
  host?: AgentiaPluginHost
  includeUncommitted?: boolean
  refresh?: boolean
  sf: SfClient
  thresholds?: Thresholds
}

const SEVERITY_ORDER = {red: 0, amber: 1, info: 2, pass: 3} as const

/** What to do so an unverified check can run in full next time. */
function unverifiedFix(name: CheckName, reason: string | undefined, hasHost: boolean): string {
  if (/target org/i.test(reason ?? '') || name === 'dependencies' || name === 'field-usage') {
    return 'Pass --target-org <alias> (or authorize the target environment with `sf org login web`) and run again.'
  }
  if (!hasHost) return 'Run without --offline so Copado data is available.'
  if (/environment is unknown/i.test(reason ?? '')) return 'Set the active story with `agentia cicd work set <story>`, or pass --target-environment <name>.'
  return 'Check the Copado connection (`agentia auth get`, `agentia cicd health-check`) and run again.'
}

/**
 * One red finding blocks the promotion. Ambers lower confidence but do not block. The numeric score is
 * there for trend lines in the report; the level is what gates.
 */
export function score(findings: Finding[]): Pick<PreflightResult, 'counts' | 'level' | 'score'> {
  const counts = {amber: 0, info: 0, pass: 0, red: 0}
  for (const f of findings) counts[f.severity]++
  const level: RiskLevel = counts.red > 0 ? 'RED' : counts.amber > 0 ? 'AMBER' : 'GREEN'
  return {counts, level, score: Math.max(0, 100 - counts.red * 35 - counts.amber * 10)}
}

export async function runPreflight(options: EngineOptions): Promise<PreflightResult> {
  const {context, host, sf} = options
  const thresholds = options.thresholds ?? DEFAULT_THRESHOLDS
  const changes = await analyzeChanges(context.repoRoot, context.baseRef, options.includeUncommitted ?? true)
  const profiler = context.targetOrg
    ? new FieldProfiler(sf, context.targetOrg, {
        cacheDir: path.join(context.repoRoot, '.preflight', 'cache'),
        maxAgeMinutes: options.cacheMinutes,
        refresh: options.refresh,
      })
    : undefined

  if (changes.files.length === 0) context.notes.push(`No changes found between ${context.baseRef} and the working tree.`)

  // Checks run one after another: they share the profiler cache, and the sf CLI is not fond of parallel calls.
  const checks: CheckResult[] = []
  for (const name of options.checks) {
    const {check, prefix} = CHECKS[name]
    let raw
    try {
      raw = await check({changes, context, host, profiler, sf, thresholds})
    } catch (error) {
      raw = {check: name, findings: [], reason: error instanceof Error ? error.message : String(error), status: 'error' as const}
    }
    // A check that could not run, or ran without some of its data (it reports a reason), has not shown the change
    // is safe, so an incomplete run can never be GREEN.
    if (raw.status !== 'ran' || raw.reason) {
      const outcome = raw.status === 'error' ? 'failed' : raw.status === 'skipped' ? 'could not run' : 'only partly ran'
      raw.findings.push({
        check: name,
        detail: `The ${name} check ${outcome}: ${raw.reason ?? 'no reason given'} Its risks are unverified.`,
        fix: unverifiedFix(name, raw.reason, Boolean(host)),
        severity: 'amber',
        title: `${name} check ${outcome}`,
      })
    }
    const sorted = [...raw.findings].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    checks.push({...raw, findings: sorted.map((f, i) => ({...f, id: `${prefix}-${String(i + 1).padStart(3, '0')}`}))})
  }
  profiler?.save()

  const all = checks.flatMap((c) => c.findings)
  return {checks, context, generatedAt: new Date().toISOString(), ...score(all)}
}

export function lastRunPath(root: string): string {
  return path.join(root, '.preflight', 'last-run.json')
}

export function saveRun(result: PreflightResult): string {
  const file = lastRunPath(result.context.repoRoot)
  // Keep the cache out of git without asking the user to edit their .gitignore.
  ensureIgnoredDir(path.dirname(file))
  fs.writeFileSync(file, JSON.stringify(result, null, 2))
  return file
}

/** Reads the last run back. The file sits in the user's repo, so anything that is not a run's shape is ignored. */
export function loadRun(root: string): PreflightResult | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(lastRunPath(root), 'utf8'))
  } catch {
    return undefined
  }
  return isPreflightResult(parsed) ? parsed : undefined
}

const LEVELS = new Set(['AMBER', 'GREEN', 'RED'])
const SEVERITIES = new Set(['amber', 'info', 'pass', 'red'])

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isPreflightResult(v: unknown): v is PreflightResult {
  if (!isRecord(v) || !LEVELS.has(v.level as string) || typeof v.score !== 'number' || typeof v.generatedAt !== 'string') return false
  if (!isRecord(v.counts) || !['amber', 'info', 'pass', 'red'].every((k) => typeof (v.counts as Record<string, unknown>)[k] === 'number')) return false
  if (!isRecord(v.context) || typeof v.context.baseRef !== 'string' || !Array.isArray(v.context.notes) || !v.context.notes.every((n) => typeof n === 'string')) return false
  if (!Array.isArray(v.checks)) return false
  return v.checks.every(
    (c) =>
      isRecord(c) &&
      typeof c.check === 'string' &&
      Array.isArray(c.findings) &&
      c.findings.every((f) => isRecord(f) && typeof f.id === 'string' && typeof f.title === 'string' && typeof f.detail === 'string' && SEVERITIES.has(f.severity as string)),
  )
}

export function allFindings(result: PreflightResult): Finding[] {
  return result.checks.flatMap((c) => c.findings)
}
