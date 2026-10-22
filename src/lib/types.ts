export type Severity = 'red' | 'amber' | 'info' | 'pass'
export type RiskLevel = 'GREEN' | 'AMBER' | 'RED'
export type CheckName = 'dependencies' | 'quality-gates' | 'history' | 'field-usage'

export const CHECK_NAMES: readonly CheckName[] = ['dependencies', 'quality-gates', 'history', 'field-usage']

export type Finding = {
  check: CheckName
  /** Plain-English explanation of why this matters. */
  detail: string
  file?: string
  /** What to do about it, phrased as an instruction the agent can act on. */
  fix?: string
  /** Stable id, for example `FG-001`, used by `preflight explain`. */
  id: string
  line?: number
  /** Machine-readable payload, for example the suggested replacement field. */
  data?: Record<string, unknown>
  severity: Severity
  title: string
}

export type CheckStatus = 'ran' | 'skipped' | 'error'

export type CheckResult = {
  check: CheckName
  findings: Finding[]
  /** Why the check was skipped or failed, when `status` is not `ran`. */
  reason?: string
  status: CheckStatus
}

export type PreflightContext = {
  /** Git ref the change set is diffed against. */
  baseRef: string
  repoRoot: string
  story?: {id?: string; name?: string; title?: string; sourceEnvironmentName?: string; pipelineId?: string}
  target?: {environmentId?: string; environmentName?: string; orgId?: string}
  /** Salesforce CLI username or alias for the target org. */
  targetOrg?: string
  /** Notes on how the context was resolved, shown in the report. */
  notes: string[]
}

export type PreflightResult = {
  checks: CheckResult[]
  context: PreflightContext
  counts: {amber: number; info: number; pass: number; red: number}
  generatedAt: string
  level: RiskLevel
  /** 0 (certain failure) to 100 (no known risk). */
  score: number
}
