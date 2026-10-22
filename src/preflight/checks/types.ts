import type {AgentiaPluginHost} from '@copado/agentia-plugin-sdk'

import type {FieldProfiler} from '../../fieldguard/profile.js'
import type {Thresholds} from '../../fieldguard/check.js'
import type {SfClient} from '../../lib/sf.js'
import type {CheckResult, Finding, PreflightContext} from '../../lib/types.js'
import type {ChangeSet} from '../changes.js'

export type CheckInput = {
  changes: ChangeSet
  context: PreflightContext
  host?: AgentiaPluginHost
  /** Present when a target org is known. */
  profiler?: FieldProfiler
  sf: SfClient
  thresholds: Thresholds
}

/** Findings before ids are assigned; `run` numbers them per check once all checks finish. */
export type DraftFinding = Omit<Finding, 'id'>

export type Check = (input: CheckInput) => Promise<Omit<CheckResult, 'findings'> & {findings: DraftFinding[]}>

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function where(file: string, line?: number): string {
  return line ? `${file}:${line}` : file
}
