import type {Finding} from '../lib/types.js'

const WHY: Record<string, string> = {
  dependencies:
    'Salesforce deploys a change as a unit. If the code references a field, object or class that is not already in the target org and is not deployed alongside it, the deployment fails with a "no such column" or "invalid type" compile error and the whole promotion rolls back.',
  'field-usage':
    'A field can exist, pass every static check and still be empty in production. Code that filters on it quietly matches nothing, and reports or automations built on it show blank data. Nothing errors, so the failure is only noticed when someone asks why the numbers are wrong.',
  history:
    'Recent history is the best predictor of the next run. A target whose promotions keep failing, a story whose last job failed, or tests that already fail in the target will usually fail the next promotion for the same reason.',
  'quality-gates':
    'Quality gates catch problems the Salesforce compiler accepts but the platform rejects at run time or at deployment: governor limits in loops, org-specific Ids, and missing test coverage that blocks production deployments.',
}

/** Plain-English explanation of a finding, without calling any AI service. */
export function explainFinding(f: Finding): string {
  const lines = [`${f.id} · ${f.title}`, '', `What we found: ${f.detail}`, '', `Why it matters: ${WHY[f.check] ?? ''}`]
  if (f.file) lines.push('', `Where: ${f.file}${f.line ? `:${f.line}` : ''}`)
  if (f.fix) lines.push('', `How to fix it: ${f.fix}`)
  const replacement = f.data?.replacement
  if (typeof replacement === 'string') {
    lines.push(
      '',
      `Suggested replacement: ${replacement} (${f.data?.replacementPct}% populated). Swap the field reference, then run \`agentia preflight run\` again to confirm the finding clears.`,
    )
  }
  return lines.join('\n')
}

export function aiPrompt(f: Finding): string {
  return [
    'You are helping a Salesforce release manager understand a pre-promotion risk finding.',
    'Explain in under 120 words, in plain English, why this matters and the safest way to fix it. Do not invent facts beyond what is given.',
    '',
    `Finding: ${f.title}`,
    `Details: ${f.detail}`,
    f.fix ? `Suggested fix: ${f.fix}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}
