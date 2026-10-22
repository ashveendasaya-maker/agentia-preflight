import path from 'node:path'

import {AgentiaCommand} from '@copado/agentia-plugin-sdk'
import {Flags} from '@oclif/core'

import {type FieldAssessment, DEFAULT_THRESHOLDS, assessFields} from '../../fieldguard/check.js'
import {FieldProfiler} from '../../fieldguard/profile.js'
import {host, runtime, sharedFlags, thresholdFlags} from '../../lib/command-support.js'
import type {Finding} from '../../lib/types.js'
import {analyzeChanges} from '../../preflight/changes.js'
import {fieldFindings, refsToProfile} from '../../preflight/checks/field-usage.js'
import {resolveContext} from '../../preflight/context.js'

export default class FieldguardCheck extends AgentiaCommand {
  static override description = `Flag changed code that relies on fields the target org's data never populates.

Scans the Apex, SOQL, Flows and LWC changed since the base branch for field references, profiles each field in
the target org, and flags dead (empty), stale and sparse fields, suggesting a similar field that real data
does use. This is the same check \`agentia preflight run\` runs as its field-usage input.`

  static override examples = [
    '<%= config.bin %> <%= command.id %> --target-org uat',
    '<%= config.bin %> <%= command.id %> -o uat --base origin/main --json',
  ]

  static override flags = {
    ...sharedFlags,
    ...thresholdFlags,
    'fail-on': Flags.string({default: 'red', description: 'Exit non-zero at this level or worse.', options: ['red', 'amber', 'never']}),
  }

  public async run(): Promise<{assessments: FieldAssessment[]; findings: Finding[]}> {
    const {flags} = await this.parse(FieldguardCheck)
    const sf = runtime.sf()
    const agentia = flags.offline ? undefined : host()
    const context = await resolveContext(
      {base: flags.base, cwd: process.cwd(), targetEnvironment: flags['target-environment'], targetOrg: flags['target-org']},
      agentia,
      sf,
    )
    if (!context.targetOrg) this.error(`No target org. ${context.notes.at(-1) ?? ''} Pass --target-org.`, {exit: 2})

    const changes = await analyzeChanges(context.repoRoot, context.baseRef)
    const profiler = new FieldProfiler(sf, context.targetOrg, {cacheDir: path.join(context.repoRoot, '.preflight', 'cache'), refresh: flags.refresh})
    const thresholds = {...DEFAULT_THRESHOLDS, deadPct: flags['dead-pct'], staleDays: flags['stale-days']}
    const assessments = await this.withSpinner(`Profiling referenced fields in ${context.targetOrg}`, () => assessFields(profiler, refsToProfile({changes}), thresholds))
    profiler.save()
    const target = context.target?.environmentName ?? context.targetOrg
    const findings: Finding[] = fieldFindings(assessments, target).map((f, i) => ({...f, id: `FG-${String(i + 1).padStart(3, '0')}`}))

    this.display(() => {
      this.log(
        host(['format.table']).format.table(
          [
            {field: 'field', header: 'Field'},
            {field: 'usage', header: 'Used as'},
            {align: 'right', field: 'pct', header: 'Populated'},
            {field: 'verdict', header: 'Verdict'},
            {field: 'suggestion', header: 'Suggested replacement'},
          ],
          assessments.map((a) => ({
            field: `${a.object}.${a.field}`,
            pct: a.profile ? `${a.profile.populatedPct}%` : '—',
            suggestion: a.suggestion ? `${a.object}.${a.suggestion.field} (${a.suggestion.populatedPct}%)` : '',
            usage: [...new Set(a.refs.map((r) => r.usage))].join(', '),
            verdict: a.verdict,
          })),
        ),
      )
      for (const f of findings.filter((x) => x.severity === 'red' || x.severity === 'amber')) {
        this.log(`\n${f.severity.toUpperCase()} ${f.id} ${f.title}\n  ${f.detail}\n  fix: ${f.fix}`)
      }
      if (assessments.length === 0) this.log('No references to existing fields in the changed code.')
    })

    const red = findings.some((f) => f.severity === 'red')
    const amber = findings.some((f) => f.severity === 'amber')
    if ((flags['fail-on'] === 'red' && red) || (flags['fail-on'] === 'amber' && (red || amber))) process.exitCode = 1
    return {assessments, findings}
  }
}
