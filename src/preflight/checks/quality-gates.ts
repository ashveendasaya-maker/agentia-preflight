import {readRepoFile} from '../../lib/git.js'
import {isTestClass} from '../../lib/metadata.js'
import {type Check, type DraftFinding, errorMessage, where} from './types.js'
import {mentionsWord} from '../../lib/text.js'

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

/** Body ranges of `for (...) { ... }` and `while (...) { ... }` loops, by character offset. */
function loopBodies(source: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  for (const m of source.matchAll(/\b(for|while)\s*\(/g)) {
    let i = m.index! + m[0].length
    let depth = 1
    while (i < source.length && depth > 0) {
      if (source[i] === '(') depth++
      else if (source[i] === ')') depth--
      i++
    }
    while (i < source.length && /\s/.test(source[i])) i++
    if (source[i] !== '{') continue
    const start = i
    depth = 0
    for (; i < source.length; i++) {
      if (source[i] === '{') depth++
      else if (source[i] === '}' && --depth === 0) break
    }
    ranges.push([start, i])
  }
  return ranges
}

const HARDCODED_ID = /'((?:001|003|005|006|00D|00G|00Q|500|701|a0[0-9A-Za-z])[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?)'/g

/** Governance rules that make Salesforce deployments or runtime fail, applied to the changed Apex only. */
function staticGates(file: string, raw: string): DraftFinding[] {
  const source = raw.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, ' '))
  const findings: DraftFinding[] = []
  const loops = loopBodies(source)
  const inLoop = (i: number) => loops.some(([s, e]) => i > s && i < e)
  for (const m of source.matchAll(/\[\s*SELECT\b/gi)) {
    if (!inLoop(m.index!)) continue
    const line = lineAt(source, m.index!)
    findings.push({
      check: 'quality-gates',
      detail: `${where(file, line)} runs a SOQL query inside a loop. With more than 100 iterations the transaction hits the governor limit and fails.`,
      file,
      fix: 'Move the query above the loop and look results up from a Map keyed by Id.',
      line,
      severity: 'amber',
      title: 'SOQL query inside a loop',
    })
  }
  for (const m of source.matchAll(/\b(insert|update|upsert|delete)\s+[A-Za-z_][A-Za-z0-9_.]*\s*;/gi)) {
    if (!inLoop(m.index!)) continue
    const line = lineAt(source, m.index!)
    findings.push({
      check: 'quality-gates',
      detail: `${where(file, line)} runs DML (${m[1]}) inside a loop. With more than 150 iterations the transaction hits the governor limit and fails.`,
      file,
      fix: 'Collect the records in a List inside the loop and run one DML statement after it.',
      line,
      severity: 'amber',
      title: 'DML inside a loop',
    })
  }
  for (const m of source.matchAll(HARDCODED_ID)) {
    const line = lineAt(source, m.index!)
    findings.push({
      check: 'quality-gates',
      detail: `${where(file, line)} hardcodes the record Id ${m[1]}. Record Ids differ between orgs, so this will not match anything after promotion.`,
      file,
      fix: 'Look the record up by a stable key (DeveloperName, External Id or a Custom Metadata setting) instead.',
      line,
      severity: 'amber',
      title: 'Hardcoded record Id',
    })
  }
  return findings
}

/**
 * Quality gates: Copado's organization governance health check (through the Agentia host), local static
 * gates over the changed Apex, test coverage evidence, and whether the project defines its own gate script.
 */
export const qualityGateCheck: Check = async ({changes, host}) => {
  const findings: DraftFinding[] = []
  const notes: string[] = []

  if (host) {
    try {
      const report = await host.organization.healthCheck()
      for (const c of report.checks) {
        if (c.status !== 'fail' && c.status !== 'warn') continue
        const critical = c.status === 'fail' && /critical|high/i.test(c.severity ?? '')
        findings.push({
          check: 'quality-gates',
          data: {checkId: c.checkId, docLink: c.docLink, severity: c.severity},
          detail: [c.description, c.impact && `Impact: ${c.impact}`].filter(Boolean).join(' ') || `Copado health check ${c.name} reported ${c.status}.`,
          fix: c.fixGuidance,
          severity: critical ? 'red' : c.status === 'fail' ? 'amber' : 'info',
          title: `Copado health check: ${c.name} (${c.status})`,
        })
      }
      if (report.summary.fail === 0 && report.summary.warn === 0) {
        findings.push({check: 'quality-gates', detail: `All ${report.summary.total} Copado health checks pass.`, severity: 'pass', title: 'Copado health check passes'})
      }
    } catch (error) {
      notes.push(`Copado health check unavailable: ${errorMessage(error)}`)
    }
  } else {
    notes.push('Copado health check skipped (no Agentia host).')
  }

  const testSources = changes.repoFiles
    .filter((f) => /\.cls$/.test(f))
    .map((f) => changes.sources.get(f) ?? readRepoFile(changes.root, f) ?? '')
    .filter((s) => isTestClass(s))

  for (const [file, source] of changes.sources) {
    if (!/\.(cls|trigger)$/.test(file)) continue
    findings.push(...staticGates(file, source))
    const name = file.split('/').pop()!.replace(/\.(cls|trigger)$/, '')
    if (/\.cls$/.test(file) && !isTestClass(source) && !testSources.some((t) => mentionsWord(t, name))) {
      findings.push({
        check: 'quality-gates',
        detail: `No test class in the repository references ${name}. Production deployments need 75% Apex coverage, and this class contributes none.`,
        file,
        fix: `Add a test class (for example ${name}Test) that exercises ${name}, and include it in the story.`,
        severity: 'amber',
        title: `No test coverage for ${name}`,
      })
    }
  }

  const hasGateScript = changes.repoFiles.some((f) => /^\.agentia_quality_gates\.(sh|cmd)$/.test(f))
  if (!hasGateScript) {
    findings.push({
      check: 'quality-gates',
      detail: 'The repository has no .agentia_quality_gates.sh or .cmd, so `agentia cicd work test` falls back to the stock sample gates.',
      fix: 'Add a project quality gate script so local gates match what the pipeline enforces.',
      severity: 'info',
      title: 'No project quality gate script',
    })
  }

  if (!findings.some((f) => f.severity === 'red' || f.severity === 'amber')) {
    findings.push({check: 'quality-gates', detail: 'No governance or coverage issues in the changed code.', severity: 'pass', title: 'Static quality gates pass'})
  }
  return {check: 'quality-gates', findings, reason: notes.join(' ') || undefined, status: 'ran'}
}
