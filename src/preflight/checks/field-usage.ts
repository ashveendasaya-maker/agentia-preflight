import {type FieldAssessment, assessFields} from '../../fieldguard/check.js'
import type {FieldRef} from '../../fieldguard/references.js'
import type {Severity} from '../../lib/types.js'
import {fieldsInChange, objectsInChange} from '../changes.js'
import {type Check, type DraftFinding, type CheckInput, errorMessage, where} from './types.js'

function describeShare(a: FieldAssessment): string {
  const p = a.profile!
  const verb = p.type === 'boolean' ? 'checked' : 'filled'
  return `${verb} on ${p.populated.toLocaleString('en-US')} of ${p.total.toLocaleString('en-US')} ${p.object} records (${p.populatedPct}%)${p.estimated ? ', estimated from a sample' : ''}`
}

function lastSet(a: FieldAssessment): string {
  const at = a.profile?.lastSetAt
  return at ? `the newest record holding a value was last modified ${at.slice(0, 10)}` : 'no record holds a value'
}

/** How risky a field reference is, given how it is used. Filtering on an empty field changes results silently. */
function severityFor(a: FieldAssessment, refs: FieldRef[]): Severity {
  const filters = refs.some((r) => r.usage === 'filter')
  const reads = refs.some((r) => r.usage !== 'write')
  switch (a.verdict) {
    case 'dead':
      return filters ? 'red' : reads ? 'amber' : 'info'
    case 'stale':
      return reads ? 'amber' : 'info'
    case 'low':
      return filters ? 'amber' : 'info'
    default:
      return 'info'
  }
}

export function fieldFindings(assessments: FieldAssessment[], target: string): DraftFinding[] {
  const findings: DraftFinding[] = []
  for (const a of assessments) {
    if (!['dead', 'stale', 'low'].includes(a.verdict)) continue
    const key = `${a.object}.${a.field}`
    // One finding per file, so the fix points at a concrete place to edit.
    const byFile = new Map<string, FieldRef[]>()
    for (const r of a.refs) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r])
    for (const [file, refs] of byFile) {
      const severity = severityFor(a, refs)
      const first = refs.find((r) => r.usage === 'filter') ?? refs[0]
      const usage = refs.some((r) => r.usage === 'filter') ? 'filters on' : refs.some((r) => r.usage === 'read') ? 'reads' : 'writes'
      const s = a.suggestion
      const impact =
        a.verdict === 'dead'
          ? usage === 'filters on'
            ? `A filter on it will match ${a.profile!.type === 'boolean' ? 'no records when it expects true' : 'almost nothing'}, so this code will silently do nothing in ${target}.`
            : `Anything built on it will show blank data in ${target}.`
          : a.verdict === 'stale'
            ? `It looks abandoned: ${lastSet(a)}.`
            : 'Most records leave it empty, so results based on it will be incomplete.'
      findings.push({
        check: 'field-usage',
        data: {
          field: key,
          lastSetAt: a.profile?.lastSetAt,
          populatedPct: a.profile?.populatedPct,
          replacement: s ? `${a.object}.${s.field}` : undefined,
          replacementPct: s?.populatedPct,
          verdict: a.verdict,
        },
        detail: `${where(file, first.line)} ${usage} ${key}, which is ${describeShare(a)} in ${target}. ${impact}${s ? ` ${a.object}.${s.field} ("${s.label}") is a similar field that real data uses: ${s.populatedPct}% ${a.profile!.type === 'boolean' ? 'checked' : 'populated'}.` : ''}`,
        file,
        fix: s
          ? `Replace ${a.field} with ${s.field} in ${file}${refs.length > 1 ? ` (lines ${refs.map((r) => r.line).join(', ')})` : ` (line ${first.line})`}, then re-run preflight.`
          : `Confirm with the business which field holds this data in ${target}; if ${a.field} is meant to be populated, add a data migration or automation step to the story.`,
        line: first.line,
        severity,
        title: `${a.verdict === 'dead' ? 'Dead' : a.verdict === 'stale' ? 'Stale' : 'Sparse'} field ${key} (${a.profile!.populatedPct}% ${a.profile!.type === 'boolean' ? 'checked' : 'populated'})`,
      })
    }
  }
  return findings
}

/** Refs to fields that already exist in the target and are not created by this story. */
export function refsToProfile(input: Pick<CheckInput, 'changes'>): FieldRef[] {
  const newFields = fieldsInChange(input.changes)
  const newObjects = objectsInChange(input.changes)
  return input.changes.scan.fields.filter(
    (r) => !newFields.has(`${r.object}.${r.field}`.toLowerCase()) && !newObjects.has(r.object.toLowerCase()),
  )
}

/**
 * Dead-Field Guard as a preflight check: profiles every field the change reads, writes or filters on in the
 * target org's data, and flags code that relies on fields real records never populate.
 */
export const fieldUsageCheck: Check = async (input) => {
  const {context, profiler, thresholds} = input
  if (!profiler || !context.targetOrg) {
    return {check: 'field-usage', findings: [], reason: 'No target org to profile field usage against.', status: 'skipped'}
  }
  const target = context.target?.environmentName ?? context.targetOrg
  try {
    const refs = refsToProfile(input)
    const assessments = (await assessFields(profiler, refs, thresholds)).filter((a) => a.verdict !== 'missing')
    const findings = fieldFindings(assessments, target)
    const healthy = assessments.filter((a) => a.verdict === 'healthy').length
    if (!findings.some((f) => f.severity === 'red' || f.severity === 'amber')) {
      findings.push({
        check: 'field-usage',
        detail: `${healthy} of ${assessments.length} referenced field(s) are populated in ${target}${assessments.length === 0 ? ' (no existing fields referenced)' : ''}.`,
        severity: 'pass',
        title: 'Referenced fields hold real data',
      })
    }
    return {check: 'field-usage', findings, status: 'ran'}
  } catch (error) {
    return {check: 'field-usage', findings: [], reason: `Field profiling failed: ${errorMessage(error)}`, status: 'error'}
  } finally {
    profiler.save()
  }
}
