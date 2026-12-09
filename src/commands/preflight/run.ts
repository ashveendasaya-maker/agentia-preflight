import {AgentiaCommand} from '@copado/agentia-plugin-sdk'
import {Flags, ux} from '@oclif/core'

import {findingRows, host, plain, runtime, sharedFlags, thresholdFlags} from '../../lib/command-support.js'
import {CHECK_NAMES, type CheckName, type PreflightResult} from '../../lib/types.js'
import {resolveContext} from '../../preflight/context.js'
import {allFindings, runPreflight, saveRun} from '../../preflight/engine.js'
import {CHECK_TITLES, verdictLine} from '../../preflight/report.js'

const LEVEL_COLOR = {AMBER: 'yellow', GREEN: 'green', RED: 'red'} as const

export default class PreflightRun extends AgentiaCommand {
  static override description = `Score the risk of promoting the active story before it happens.

Runs four checks against the promotion target and combines them into one GREEN / AMBER / RED verdict:
  dependencies    referenced fields, objects and Apex classes exist in the target or travel with the story
  quality-gates   Copado health check, governor-limit patterns, hardcoded Ids, test coverage evidence
  history         recent promotions into the target, the story's last job, related test results in the target
  field-usage     Dead-Field Guard: fields the change relies on that real records never populate

Exits with code 1 on RED (or on AMBER with --fail-on amber), so it can gate \`agentia cicd work submit\`.`

  static override examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --target-org uat --json',
    '<%= config.bin %> <%= command.id %> --check field-usage --check dependencies',
    '<%= config.bin %> <%= command.id %> --offline --target-org uat --base origin/main',
  ]

  static override flags = {
    ...sharedFlags,
    ...thresholdFlags,
    check: Flags.string({char: 'c', description: 'Run only these checks.', multiple: true, options: [...CHECK_NAMES]}),
    'fail-on': Flags.string({default: 'red', description: 'Exit non-zero at this level or worse.', options: ['red', 'amber', 'never']}),
    'include-uncommitted': Flags.boolean({allowNo: true, default: true, description: 'Include uncommitted and untracked files in the change set.'}),
  }

  public async run(): Promise<PreflightResult> {
    const {flags} = await this.parse(PreflightRun)
    const agentia = flags.offline ? undefined : host()
    const sf = runtime.sf()

    const context = await this.withSpinner('Resolving story and target', () =>
      resolveContext({base: flags.base, cwd: process.cwd(), targetEnvironment: flags['target-environment'], targetOrg: flags['target-org']}, agentia, sf),
    )
    const result = await this.withSpinner(`Running preflight against ${context.target?.environmentName ?? context.targetOrg ?? 'local checks only'}`, () =>
      runPreflight({
        checks: (flags.check as CheckName[] | undefined) ?? [...CHECK_NAMES],
        context,
        host: agentia,
        includeUncommitted: flags['include-uncommitted'],
        refresh: flags.refresh,
        sf,
        thresholds: {deadPct: flags['dead-pct'], lowPct: Math.max(5, flags['dead-pct']), staleDays: flags['stale-days']},
      }),
    )
    const saved = saveRun(result)

    this.display(() => {
      const story = context.story ? plain(`${context.story.name}${context.story.title ? ` — ${context.story.title}` : ''}`) : 'no active story'
      this.log('')
      this.log(`${ux.colorize(LEVEL_COLOR[result.level], ux.colorize('bold', `  PREFLIGHT ${result.level}  `))}  score ${result.score}/100  ·  ${story}  →  ${context.target?.environmentName ?? context.targetOrg ?? '?'}`)
      this.log(verdictLine(result))
      this.log('')
      for (const c of result.checks) {
        const red = c.findings.filter((f) => f.severity === 'red').length
        const amber = c.findings.filter((f) => f.severity === 'amber').length
        const state = c.status !== 'ran' ? ux.colorize('dim', c.status) : red ? ux.colorize('red', `${red} red`) : amber ? ux.colorize('yellow', `${amber} amber`) : ux.colorize('green', 'clear')
        this.log(`  ${CHECK_TITLES[c.check].padEnd(34)} ${state}${c.reason ? ux.colorize('dim', `  (${c.reason})`) : ''}`)
      }
      const actionable = allFindings(result).filter((f) => f.severity === 'red' || f.severity === 'amber')
      if (actionable.length > 0) {
        this.log('')
        this.log(
          agentia
            ? agentia.format.table(
                [
                  {field: 'id', header: 'Id'},
                  {field: 'severity', header: 'Level'},
                  {field: 'title', header: 'Finding', wrap: true},
                  {field: 'where', header: 'Where'},
                ],
                findingRows(actionable),
              )
            : findingRows(actionable).map((r) => `  ${r.id}  ${r.severity}  ${r.title}  ${r.where}`).join('\n'),
        )
        this.log('')
        for (const f of actionable) this.log(`  ${ux.colorize('bold', f.id)} fix: ${f.fix ?? 'see `agentia preflight explain ' + f.id + '`'}`)
      }
      for (const note of context.notes) this.log(ux.colorize('dim', `  note: ${plain(note)}`))
      this.log('')
      this.log(ux.colorize('dim', `  Saved to ${saved}. Next: agentia preflight explain <id> · agentia preflight report`))
    })

    const failOn = flags['fail-on']
    if ((failOn === 'red' && result.level === 'RED') || (failOn === 'amber' && result.level !== 'GREEN')) process.exitCode = 1
    return result
  }
}
