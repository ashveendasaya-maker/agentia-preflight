import type {CheckName, Finding, PreflightResult, RiskLevel, Severity} from '../lib/types.js'

export const CHECK_TITLES: Record<CheckName, string> = {
  dependencies: 'Dependencies',
  'field-usage': 'Field usage (Dead-Field Guard)',
  history: 'Job, promotion and test history',
  'quality-gates': 'Quality gates',
}

const ICON: Record<Severity, string> = {amber: '🟠', info: 'ℹ️', pass: '✅', red: '🔴'}
const LEVEL_ICON: Record<RiskLevel, string> = {AMBER: '🟠', GREEN: '🟢', RED: '🔴'}

export function verdictLine(result: PreflightResult): string {
  const {level, counts} = result
  if (level === 'RED') return `Do not promote: ${counts.red} blocking finding(s) must be fixed first.`
  if (level === 'AMBER') return `Promotion can proceed with care: ${counts.amber} warning(s) to review.`
  return 'Ready to promote: no known risks.'
}

function storyLabel(result: PreflightResult): string {
  const s = result.context.story
  return s ? `${s.name ?? s.id}${s.title ? ` — ${s.title}` : ''}` : 'No active story'
}

function targetLabel(result: PreflightResult): string {
  const t = result.context.target
  const org = result.context.targetOrg
  if (t?.environmentName) return org ? `${t.environmentName} (sf org: ${org})` : t.environmentName
  return org ?? 'unknown'
}

/**
 * Output encoding for the reports. Each function escapes in a single pass with a fixed table, so every character
 * that matters is handled and the order of replacements cannot undo an earlier one.
 */
function encodeWith(table: Readonly<Record<string, string>>, pattern: RegExp, s: unknown): string {
  return String(s).replace(pattern, (ch) => table[ch] ?? ch)
}

const HTML_ENTITIES: Readonly<Record<string, string>> = {'"': '&quot;', '&': '&amp;', "'": '&#39;', '<': '&lt;', '>': '&gt;'}

/** Markdown punctuation that can start a link, image, HTML tag or emphasis, and the table separators. */
const MD_CELL: Readonly<Record<string, string>> = {
  '\n': ' ', '\r': ' ', '!': '\\!', '&': '&amp;', '(': '\\(', ')': '\\)', '*': '\\*', '<': '&lt;', '>': '&gt;',
  '[': '\\[', '\\': '\\\\', ']': '\\]', '_': '\\_', '`': "'", '|': '\\|',
}

/** Free text: links, images and HTML are neutralised; `code` spans in Preflight's own fix text are kept. */
const MD_TEXT: Readonly<Record<string, string>> = {'!': '\\!', '&': '&amp;', '<': '&lt;', '>': '&gt;', '[': '\\[', ']': '\\]'}

/** Inside a code span nothing renders, so only what would end the span or break the table row is changed. */
const MD_CODE: Readonly<Record<string, string>> = {'\n': ' ', '\r': ' ', '`': "'", '|': '\\|'}

/** Slack mrkdwn: Slack asks for exactly &, < and > to be escaped, which also stops <url|text> links and @mentions. */
const SLACK: Readonly<Record<string, string>> = {'&': '&amp;', '<': '&lt;', '>': '&gt;'}

function slack(s: unknown): string {
  return encodeWith(SLACK, /[&<>]/g, s)
}

/** A value inside a Markdown table cell: plain text only, on one line. */
function esc(s: unknown): string {
  return encodeWith(MD_CELL, /[\n\r!&()*<>[\\\]_`|]/g, s)
}

/** Free text in the Markdown body. */
function text(s: unknown): string {
  return encodeWith(MD_TEXT, /[!&<>[\]]/g, s)
}

/** A value shown as inline code. */
function code(s: unknown): string {
  return `\`${encodeWith(MD_CODE, /[\n\r`|]/g, s)}\``
}

export function renderMarkdown(result: PreflightResult): string {
  const lines: string[] = []
  lines.push(`# Preflight readiness report: ${LEVEL_ICON[result.level] ?? ''} ${esc(result.level)}`, '')
  lines.push(`**${verdictLine(result)}**`, '')
  lines.push('| | |', '|---|---|')
  lines.push(`| Story | ${esc(storyLabel(result))} |`)
  lines.push(`| Target | ${esc(targetLabel(result))} |`)
  lines.push(`| Compared against | ${esc(result.context.baseRef)} |`)
  lines.push(`| Risk score | ${result.score}/100 |`)
  lines.push(`| Findings | ${result.counts.red} red, ${result.counts.amber} amber, ${result.counts.info} info, ${result.counts.pass} passed |`)
  lines.push(`| Generated | ${esc(result.generatedAt)} |`, '')

  lines.push('## Checks', '', '| Check | Status | Red | Amber |', '|---|---|---|---|')
  for (const c of result.checks) {
    const red = c.findings.filter((f) => f.severity === 'red').length
    const amber = c.findings.filter((f) => f.severity === 'amber').length
    const status = c.status === 'ran' ? (red ? '🔴 blocking' : amber ? '🟠 warnings' : '✅ clear') : c.status === 'skipped' ? '⏭️ skipped' : '⚠️ error'
    lines.push(`| ${CHECK_TITLES[c.check]} | ${status}${c.reason ? ` — ${esc(c.reason)}` : ''} | ${red} | ${amber} |`)
  }
  lines.push('')

  const actionable = result.checks.flatMap((c) => c.findings).filter((f) => f.severity === 'red' || f.severity === 'amber')
  if (actionable.length > 0) {
    lines.push('## What to fix', '')
    for (const f of actionable) lines.push(...findingMarkdown(f))
  }
  const other = result.checks.flatMap((c) => c.findings).filter((f) => f.severity === 'info' || f.severity === 'pass')
  if (other.length > 0) {
    lines.push('## Passed and informational', '')
    for (const f of other) lines.push(`- ${ICON[f.severity] ?? ''} **${text(f.id)}** ${text(f.title)}: ${text(f.detail)}`)
    lines.push('')
  }
  if (result.context.notes.length > 0) {
    lines.push('## Notes', '', ...result.context.notes.map((n) => `- ${text(n)}`), '')
  }
  lines.push('---', '_Generated by `agentia preflight report`._', '')
  return lines.join('\n')
}

function findingMarkdown(f: Finding): string[] {
  const out = [`### ${ICON[f.severity] ?? ''} ${text(f.id)} · ${text(f.title)}`, '', text(f.detail), '']
  if (f.file) out.push(`- **Where:** ${esc(`${f.file}${f.line ? `:${f.line}` : ''}`)}`)
  if (f.fix) out.push(`- **Fix:** ${text(f.fix)}`)
  out.push(`- **Explain:** ${code(`agentia preflight explain ${f.id}`)}`, '')
  return out
}

function html(s: unknown): string {
  return encodeWith(HTML_ENTITIES, /["&'<>]/g, s)
}

/** Self-contained HTML report: no external assets, so it can be attached or opened offline. */
export function renderHtml(result: PreflightResult): string {
  const findings = result.checks.flatMap((c) => c.findings)
  const card = (f: Finding) => `
    <article class="finding ${html(f.severity)}">
      <header><span class="pill ${html(f.severity)}">${html(f.severity.toUpperCase())}</span><code>${html(f.id)}</code><h3>${html(f.title)}</h3></header>
      <p>${html(f.detail)}</p>
      ${f.file ? `<p class="where">${html(f.file)}${f.line ? `:${html(String(f.line))}` : ''}</p>` : ''}
      ${f.fix ? `<p class="fix"><strong>Fix:</strong> ${html(f.fix)}</p>` : ''}
    </article>`
  const rows = result.checks
    .map((c) => {
      const red = c.findings.filter((f) => f.severity === 'red').length
      const amber = c.findings.filter((f) => f.severity === 'amber').length
      const state = c.status !== 'ran' ? c.status : red ? 'blocking' : amber ? 'warnings' : 'clear'
      return `<tr><td>${html(CHECK_TITLES[c.check] ?? String(c.check))}</td><td><span class="state ${html(state)}">${html(state)}</span>${c.reason ? `<div class="reason">${html(c.reason)}</div>` : ''}</td><td>${red}</td><td>${amber}</td></tr>`
    })
    .join('')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Preflight Report</title>
<style>
:root{--bg:#f7f7f5;--fg:#1d1d1b;--muted:#6b6b66;--card:#fff;--line:#e4e4df;--red:#c62828;--amber:#b26a00;--green:#2e7d32;--info:#1f5fa8}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--fg:#ecece8;--muted:#a3a39c;--card:#1e1e1c;--line:#33332f;--red:#ef5350;--amber:#ffb74d;--green:#66bb6a;--info:#64b5f6}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:900px;margin:0 auto;padding:32px 16px}
.hero{display:flex;gap:20px;align-items:center;flex-wrap:wrap;padding:24px;border-radius:14px;background:var(--card);border:1px solid var(--line)}
.badge{font-weight:800;font-size:28px;padding:10px 18px;border-radius:10px;color:#fff}
.badge.RED{background:var(--red)}.badge.AMBER{background:var(--amber)}.badge.GREEN{background:var(--green)}
.hero h1{margin:0;font-size:20px}.hero p{margin:4px 0 0;color:var(--muted)}
dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:20px 0}dt{color:var(--muted)}dd{margin:0}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:10px;overflow:hidden}
th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:600}
.state{font-weight:600}.state.blocking{color:var(--red)}.state.warnings{color:var(--amber)}.state.clear{color:var(--green)}.state.skipped,.state.error{color:var(--muted)}
.reason{color:var(--muted);font-size:13px}
.finding{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--line);border-radius:10px;padding:14px 16px;margin:12px 0}
.finding.red{border-left-color:var(--red)}.finding.amber{border-left-color:var(--amber)}.finding.pass{border-left-color:var(--green)}.finding.info{border-left-color:var(--info)}
.finding header{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.finding h3{margin:0;font-size:16px}
.pill{font-size:11px;font-weight:700;padding:2px 8px;border-radius:99px;color:#fff;background:var(--muted)}
.pill.red{background:var(--red)}.pill.amber{background:var(--amber)}.pill.pass{background:var(--green)}.pill.info{background:var(--info)}
.where{font-family:ui-monospace,Consolas,monospace;font-size:13px;color:var(--muted);overflow-wrap:anywhere}.fix{margin-bottom:0}
h2{margin-top:32px}code{font-family:ui-monospace,Consolas,monospace}footer{color:var(--muted);margin-top:32px;font-size:13px}
</style></head><body><main>
<section class="hero"><div class="badge ${html(result.level)}">${html(result.level)}</div><div><h1>${html(verdictLine(result))}</h1><p>Risk score ${html(String(result.score))}/100 · ${html(String(result.counts.red))} red · ${html(String(result.counts.amber))} amber · ${html(String(result.counts.pass))} passed</p></div></section>
<dl><dt>Story</dt><dd>${html(storyLabel(result))}</dd><dt>Target</dt><dd>${html(targetLabel(result))}</dd><dt>Compared against</dt><dd><code>${html(result.context.baseRef)}</code></dd><dt>Generated</dt><dd>${html(result.generatedAt)}</dd></dl>
<h2>Checks</h2><table><thead><tr><th>Check</th><th>Status</th><th>Red</th><th>Amber</th></tr></thead><tbody>${rows}</tbody></table>
<h2>Findings</h2>${findings.map(card).join('') || '<p>No findings.</p>'}
${result.context.notes.length ? `<h2>Notes</h2><ul>${result.context.notes.map((n) => `<li>${html(n)}</li>`).join('')}</ul>` : ''}
<footer>Generated by agentia preflight report.</footer>
</main></body></html>
`
}

/** Slack incoming-webhook payload (Block Kit). */
export function slackPayload(result: PreflightResult): Record<string, unknown> {
  const blocking = result.checks.flatMap((c) => c.findings).filter((f) => f.severity === 'red' || f.severity === 'amber').slice(0, 8)
  const text = `${LEVEL_ICON[result.level] ?? ''} Preflight ${slack(result.level)} for ${slack(storyLabel(result))} → ${slack(targetLabel(result))}`
  return {
    blocks: [
      {text: {text, type: 'plain_text'}, type: 'header'},
      {text: {text: `*${verdictLine(result)}*\nRisk score ${slack(result.score)}/100 · ${slack(result.counts.red)} red · ${slack(result.counts.amber)} amber · ${slack(result.counts.pass)} passed`, type: 'mrkdwn'}, type: 'section'},
      ...(blocking.length
        ? [{text: {text: blocking.map((f) => `${ICON[f.severity] ?? ''} *${slack(f.id)}* ${slack(f.title)}${f.fix ? `\n    _Fix:_ ${slack(f.fix)}` : ''}`).join('\n'), type: 'mrkdwn'}, type: 'section'}]
        : []),
    ],
    text,
  }
}
