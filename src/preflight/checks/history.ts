import {isTestClass} from '../../lib/metadata.js'
import {readRepoFile} from '../../lib/git.js'
import {soqlString} from '../../lib/sf.js'
import {type Check, type DraftFinding, errorMessage} from './types.js'

const FAILED = /fail|error|conflict|cancel/i
const DAY = 86_400_000

/**
 * Track record: recent Copado promotions into the target environment, recent jobs for this story, and the
 * latest Apex test results in the target org for tests that cover the changed classes.
 */
export const historyCheck: Check = async ({changes, context, host, sf}) => {
  const findings: DraftFinding[] = []
  const notes: string[] = []
  const target = context.target?.environmentName

  if (host) {
    if (!target) {
      // Promotions into other environments say nothing about this target, so do not judge it on them.
      notes.push('Promotion history skipped: the target Copado environment is unknown (set an active story or pass --target-environment).')
    } else {
      try {
        const promotions = await host.promotion.list({pageSize: 50})
        const recent = promotions
          .filter((p) => p.destinationEnvironmentName?.toLowerCase() === target.toLowerCase())
          .filter((p) => !p.isBackPromotion)
          .filter((p) => !p.createdDate || Date.now() - Date.parse(p.createdDate) < 30 * DAY)
          .sort((a, b) => Date.parse(b.createdDate ?? '0') - Date.parse(a.createdDate ?? '0'))
          .slice(0, 10)
        const failed = recent.filter((p) => FAILED.test(p.status ?? ''))
        if (recent.length > 0 && failed.length / recent.length >= 0.3) {
          findings.push({
            check: 'history',
            data: {failed: failed.map((p) => ({name: p.name, status: p.status}))},
            detail: `${failed.length} of the last ${recent.length} promotions into ${target} did not complete (${failed.map((p) => `${p.name}: ${p.status}`).join(', ')}). The environment may be drifting or blocked.`,
            fix: `Check the failed promotions with \`agentia cicd promotion get <id>\` before adding another change to ${target}.`,
            severity: 'amber',
            title: `Unstable target: ${failed.length}/${recent.length} recent promotions failed`,
          })
        } else if (recent.length > 0) {
          findings.push({
            check: 'history',
            detail: `${recent.length - failed.length} of the last ${recent.length} promotions into ${target} completed.`,
            severity: 'pass',
            title: 'Target promotions are healthy',
          })
        } else {
          findings.push({
            check: 'history',
            detail: `No promotions into ${target} in the last 30 days, so there is no track record to judge.`,
            severity: 'info',
            title: 'No recent promotions to target',
          })
        }
      } catch (error) {
        notes.push(`Promotion history unavailable: ${errorMessage(error)}`)
      }
    }

    const storyName = context.story?.name
    if (storyName) {
      try {
        const jobs = (await host.job.list({name: storyName, pageSize: 20}))
          .filter((j) => j.name?.includes(storyName))
          .sort((a, b) => Date.parse(b.createdDate ?? '0') - Date.parse(a.createdDate ?? '0'))
        const last = jobs[0]
        if (last && FAILED.test(last.status ?? '')) {
          const step = last.steps?.find((s) => FAILED.test(s.status ?? ''))
          findings.push({
            check: 'history',
            data: {jobId: last.id, step: step?.name},
            detail: `The latest job for ${storyName} (${last.templateName ?? last.name}) ended ${last.status}${step ? ` at step "${step.name}"` : ''}, and nothing has run since.`,
            fix: `Read the job log with \`agentia cicd job log get ${last.id}\` and fix the cause before promoting.`,
            severity: 'red',
            title: `Last job for ${storyName} failed`,
          })
        }
      } catch (error) {
        notes.push(`Job history unavailable: ${errorMessage(error)}`)
      }
    }
  } else {
    notes.push('Copado promotion and job history skipped (no Agentia host).')
  }

  if (context.targetOrg) {
    const changedClasses = [...changes.sources.keys()].filter((f) => /\.cls$/.test(f)).map((f) => f.split('/').pop()!.replace(/\.cls$/, ''))
    const tests = new Set<string>()
    for (const f of changes.repoFiles.filter((f) => /\.cls$/.test(f))) {
      const source = changes.sources.get(f) ?? readRepoFile(changes.root, f) ?? ''
      if (!isTestClass(source)) continue
      const name = f.split('/').pop()!.replace(/\.cls$/, '')
      if (changedClasses.includes(name) || changedClasses.some((c) => mentionsWord(source, c))) tests.add(name)
    }
    if (tests.size > 0) {
      try {
        const result = await sf.query(
          `SELECT ApexClass.Name, MethodName, Outcome, Message, TestTimestamp FROM ApexTestResult WHERE ApexClass.Name IN (${[...tests].map(soqlString).join(', ')}) AND TestTimestamp = LAST_N_DAYS:14 ORDER BY TestTimestamp DESC LIMIT 500`,
          context.targetOrg,
        )
        const latest = new Map<string, Record<string, unknown>>()
        for (const r of result.records) {
          const cls = (r.ApexClass as {Name?: string} | null)?.Name
          const key = `${cls}.${r.MethodName}`
          if (!latest.has(key)) latest.set(key, r)
        }
        const failing = [...latest.entries()].filter(([, r]) => r.Outcome === 'Fail' || r.Outcome === 'CompileFail')
        if (failing.length > 0) {
          findings.push({
            check: 'history',
            data: {failing: failing.map(([k]) => k)},
            detail: `The most recent run in ${target ?? context.targetOrg} of ${failing.length} test method(s) covering this change failed: ${failing.slice(0, 5).map(([k, r]) => `${k} (${String(r.Message ?? '').slice(0, 80)})`).join('; ')}.`,
            fix: 'Run the tests against the target with `agentia cicd work test apex --apex-test-classes <classes>` and fix them, or confirm this story is the fix.',
            severity: 'amber',
            title: `${failing.length} related test method(s) failing in target`,
          })
        } else if (latest.size > 0) {
          findings.push({check: 'history', detail: `${latest.size} related test method(s) passed on their last run in the target.`, severity: 'pass', title: 'Related tests pass in target'})
        } else {
          findings.push({
            check: 'history',
            detail: `None of the related test classes (${[...tests].join(', ')}) ran in the target in the last 14 days.`,
            severity: 'info',
            title: 'No recent test runs in target',
          })
        }
      } catch (error) {
        notes.push(`Target test results unavailable: ${errorMessage(error)}`)
      }
    }
  }

  const ran = findings.length > 0
  return {check: 'history', findings, reason: notes.join(' ') || undefined, status: ran ? 'ran' : 'skipped'}
}

/** Whole-word search without building a RegExp from a file name, which may hold regex syntax. */
function mentionsWord(source: string, word: string): boolean {
  if (!word) return false
  const isWordChar = (ch: string | undefined) => ch !== undefined && /\w/.test(ch)
  for (let at = source.indexOf(word); at !== -1; at = source.indexOf(word, at + 1)) {
    if (!isWordChar(source[at - 1]) && !isWordChar(source[at + word.length])) return true
  }
  return false
}
