import path from 'node:path'

import {AgentiaCommand} from '@copado/agentia-plugin-sdk'
import {Flags} from '@oclif/core'

import {DEFAULT_THRESHOLDS, verdictFor} from '../../fieldguard/check.js'
import {type FieldProfile, FieldProfiler, isProfileable} from '../../fieldguard/profile.js'
import {host, plain, runtime, thresholdFlags} from '../../lib/command-support.js'
import {repoRoot} from '../../lib/git.js'
import {isApiName} from '../../lib/sf.js'

const MAX_OBJECTS = 20
const MAX_FIELDS = 200

export default class FieldguardScan extends AgentiaCommand {
  static override description = `Profile how much real data uses each field in an org.

For each field: how many records hold a value (for checkboxes, how many are checked), the share of records,
and when the newest record holding a value was last modified. Uses aggregate SOQL through the Salesforce CLI,
so it only needs read access to the object. Results are cached for an hour in .preflight/cache.`

  static override examples = [
    '<%= config.bin %> <%= command.id %> --target-org uat --object Account',
    '<%= config.bin %> <%= command.id %> -o uat --object Account --field Is_Key_Account__c --field Key_Account__c',
    '<%= config.bin %> <%= command.id %> -o uat --object Opportunity --custom-only --json',
  ]

  static override flags = {
    ...thresholdFlags,
    'custom-only': Flags.boolean({default: false, description: 'Profile custom fields only.'}),
    field: Flags.string({char: 'f', description: 'Fields to profile. Defaults to every data field on the object.', multiple: true}),
    limit: Flags.integer({default: 60, description: 'Maximum fields to profile per object (each one costs a query).', max: MAX_FIELDS, min: 1}),
    object: Flags.string({char: 's', description: 'sObject API name to profile.', multiple: true, required: true}),
    refresh: Flags.boolean({default: false, description: 'Ignore the cache and query the org again.'}),
    'target-org': Flags.string({char: 'o', description: 'Salesforce CLI alias or username.', required: true}),
  }

  public async run(): Promise<{profiles: Array<FieldProfile & {verdict: string}>}> {
    const {flags} = await this.parse(FieldguardScan)
    // Each object and field costs org queries, so the lists a user can pass are bounded.
    if (flags.object.length > MAX_OBJECTS) this.error(`Pass at most ${MAX_OBJECTS} --object values per run.`, {exit: 2})
    if ((flags.field?.length ?? 0) > MAX_FIELDS) this.error(`Pass at most ${MAX_FIELDS} --field values per run.`, {exit: 2})
    for (const name of [...flags.object, ...(flags.field ?? [])]) {
      if (!isApiName(name)) this.error(`"${plain(name)}" is not a Salesforce API name (letters, digits and underscores, starting with a letter).`, {exit: 2})
    }
    let cacheDir: string | undefined
    try {
      cacheDir = path.join(await repoRoot(process.cwd()), '.preflight', 'cache')
    } catch {
      // Outside a git repo: run without a cache.
    }
    const profiler = new FieldProfiler(runtime.sf(), flags['target-org'], {cacheDir, refresh: flags.refresh})
    const thresholds = {...DEFAULT_THRESHOLDS, deadPct: flags['dead-pct'], staleDays: flags['stale-days']}
    const profiles: Array<FieldProfile & {verdict: string}> = []

    for (const object of flags.object) {
      const describe = await profiler.describe(object)
      if (!describe) this.error(`Object ${object} does not exist in ${flags['target-org']}.`, {exit: 2})
      const fields = flags.field
        ? flags.field.map((f) => describe.fields.find((d) => d.name.toLowerCase() === f.toLowerCase()) ?? this.error(`${object}.${f} does not exist.`, {exit: 2}))
        : describe.fields.filter((f) => isProfileable(f) && (!flags['custom-only'] || f.custom)).slice(0, flags.limit)
      await this.withSpinner(`Profiling ${fields.length} field(s) on ${describe.name}`, async () => {
        for (const field of fields) {
          const p = await profiler.profile(describe.name, field.name)
          if (p) profiles.push({...p, verdict: verdictFor(p, thresholds)})
        }
      })
    }
    profiler.save()

    this.display(() => {
      const rows = profiles
        .sort((a, b) => a.populatedPct - b.populatedPct)
        .map((p) => ({
          field: `${p.object}.${p.field}`,
          lastSet: p.lastSetAt?.slice(0, 10) ?? '—',
          pct: `${p.populatedPct}%${p.estimated ? '*' : ''}`,
          populated: `${p.populated}/${p.total}`,
          type: p.type,
          verdict: p.verdict,
        }))
      this.log(
        host(['format.table']).format.table(
          [
            {field: 'field', header: 'Field'},
            {field: 'type', header: 'Type'},
            {align: 'right', field: 'populated', header: 'Populated'},
            {align: 'right', field: 'pct', header: '%'},
            {field: 'lastSet', header: 'Newest value'},
            {field: 'verdict', header: 'Verdict'},
          ],
          rows,
        ),
      )
      if (profiles.some((p) => p.estimated)) this.log('* estimated from the 2,000 most recently modified records (field cannot be filtered).')
    })
    return {profiles}
  }
}
