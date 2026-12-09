import {type AgentiaPluginHost, type HostMethodPath, getAgentiaHost} from '@copado/agentia-plugin-sdk'
import {Flags} from '@oclif/core'

import {SalesforceCli, type SfClient} from './sf.js'
import type {Finding, Severity} from './types.js'

/** Host methods Preflight uses. Keep in sync with `agentia.requires` in package.json. */
export const HOST_REQUIRES: readonly HostMethodPath[] = [
  'environment.get',
  'environment.list',
  'format.table',
  'job.list',
  'organization.healthCheck',
  'pipeline.get',
  'promotion.list',
  'work.getWorkItem',
  'workspace.current',
]

/** Swappable so tests can run commands against a fake Salesforce org. */
export const runtime: {sf: () => SfClient} = {sf: () => new SalesforceCli()}

export function host(requires: readonly HostMethodPath[] = HOST_REQUIRES): AgentiaPluginHost {
  return getAgentiaHost({requires})
}

export const sharedFlags = {
  base: Flags.string({char: 'b', description: 'Git ref to diff against. Defaults to origin/<story base branch>, then origin/main.'}),
  offline: Flags.boolean({default: false, description: 'Skip Copado calls; run only the git and Salesforce CLI checks.'}),
  refresh: Flags.boolean({default: false, description: 'Ignore cached field-usage profiles and query the org again.'}),
  'target-environment': Flags.string({char: 'e', description: 'Copado environment name to promote into. Defaults to the next environment in the story pipeline.'}),
  'target-org': Flags.string({char: 'o', description: 'Salesforce CLI alias or username of the target org. Defaults to the org matching the target environment.'}),
}

export const thresholdFlags = {
  'dead-pct': Flags.integer({default: 1, description: 'A field populated on less than this % of records is dead.'}),
  'stale-days': Flags.integer({default: 365, description: 'A field whose newest value is older than this many days is stale.'}),
}

/**
 * Text from outside Preflight (Copado records, Slack, the AI agent, the org) printed to the terminal: control
 * characters are removed so a value cannot forge extra log lines' formatting or send terminal escape codes.
 * Newlines and tabs are kept.
 */
export function plain(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replaceAll(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '')
}

const MARK: Record<Severity, string> = {amber: 'AMBER', info: 'info', pass: 'pass', red: 'RED'}

export function findingRows(findings: Finding[]): Array<Record<string, unknown>> {
  return findings.map((f) => ({id: f.id, severity: MARK[f.severity], title: f.title, where: f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : ''}))
}
