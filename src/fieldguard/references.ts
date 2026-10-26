/**
 * Extracts sObject field references from Apex, SOQL, Flow and LWC source.
 *
 * This is a deliberately small, regex-based scanner rather than a full Apex parser. It finds the references
 * that matter for promotion risk (SOQL select/filter/order fields, typed record access, schema tokens, Flow
 * record elements, LWC schema imports) and ignores anything it cannot attribute to a concrete object.
 */

export type RefSource = 'apex' | 'flow' | 'lwc' | 'soql'
/** `filter` covers WHERE and ORDER BY, where an empty field silently changes which records come back. */
export type RefUsage = 'filter' | 'read' | 'write'

export type FieldRef = {
  field: string
  file: string
  line: number
  object: string
  source: RefSource
  usage: RefUsage
}

export type ObjectRef = {file: string; line: number; object: string}

export type ScanResult = {fields: FieldRef[]; objects: ObjectRef[]}

/** Standard objects that commonly appear as variable types. Custom objects are recognised by `__c`. */
const STANDARD_OBJECTS = new Set(
  [
    'Account', 'Asset', 'Campaign', 'CampaignMember', 'Case', 'Contact', 'Contract', 'Event', 'Lead', 'Opportunity',
    'OpportunityLineItem', 'Order', 'OrderItem', 'Pricebook2', 'PricebookEntry', 'Product2', 'Quote', 'Task', 'User',
  ].map((s) => s.toLowerCase()),
)

const SOQL_KEYWORDS = new Set(['and', 'or', 'not', 'null', 'true', 'false', 'in', 'like', 'includes', 'excludes', 'asc', 'desc', 'nulls', 'first', 'last'])

export function isSObjectName(name: string): boolean {
  return /__(c|mdt|e)$/i.test(name) || STANDARD_OBJECTS.has(name.toLowerCase())
}

function lineAt(text: string, index: number): number {
  let line = 1
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++
  return line
}

/** Blanks out comments while keeping offsets and line numbers intact. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, ' '))
}

/** Splits on `sep` at parenthesis depth 0. */
function splitTopLevel(text: string, sep: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const ch of text) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === sep && depth === 0) {
      parts.push(current)
      current = ''
    } else current += ch
  }
  parts.push(current)
  return parts
}

/** Index of a keyword at parenthesis depth 0, so subqueries do not confuse clause boundaries. */
function topLevelIndex(text: string, keyword: RegExp, from = 0): number {
  let depth = 0
  for (let i = from; i < text.length; i++) {
    const ch = text[i]
    if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (depth === 0 && /\s/.test(text[i - 1] ?? ' ')) {
      const m = text.slice(i).match(keyword)
      if (m && m.index === 0) return i
    }
  }
  return -1
}

type SoqlField = {name: string; offset: number; usage: RefUsage}

export type ParsedSoql = {fields: SoqlField[]; object?: string; objectOffset?: number}

/** Parses the top-level SELECT of a SOQL string. Relationship paths (`Account.Name`) are skipped. */
export function parseSoql(soql: string): ParsedSoql {
  const selectMatch = soql.match(/^\s*SELECT\s+/i)
  if (!selectMatch) return {fields: []}
  const fromIdx = topLevelIndex(soql, /FROM\s+/i, selectMatch[0].length)
  if (fromIdx < 0) return {fields: []}
  const fromMatch = soql.slice(fromIdx).match(/^FROM\s+([A-Za-z0-9_]+)/i)
  if (!fromMatch) return {fields: []}
  const object = fromMatch[1]
  const fields: SoqlField[] = []

  const add = (raw: string, offset: number, usage: RefUsage) => {
    const name = raw.trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || SOQL_KEYWORDS.has(name.toLowerCase())) return
    fields.push({name, offset, usage})
  }

  // SELECT list
  let cursor = selectMatch[0].length
  for (const part of splitTopLevel(soql.slice(cursor, fromIdx), ',')) {
    const trimmed = part.trim()
    const offset = cursor + part.indexOf(trimmed)
    cursor += part.length + 1
    if (/^\(\s*SELECT/i.test(trimmed) || /^TYPEOF\b/i.test(trimmed)) continue
    const agg = trimmed.match(/^[A-Za-z_]+\(\s*([A-Za-z0-9_.]+)\s*\)/)
    const token = agg ? agg[1] : trimmed.split(/\s+/)[0]
    add(token, offset, 'read')
  }

  // WHERE / ORDER BY / GROUP BY clauses
  const rest = soql.slice(fromIdx + fromMatch[0].length)
  const restOffset = fromIdx + fromMatch[0].length
  const comparison = /([A-Za-z_][A-Za-z0-9_.]*)\s*(?:!=|<>|<=|>=|=|<|>|\bNOT\s+IN\b|\bNOT\s+LIKE\b|\bLIKE\b|\bIN\b|\bINCLUDES\b|\bEXCLUDES\b)/gi
  const whereIdx = topLevelIndex(rest, /WHERE\s/i)
  const clauseEnd = /(GROUP\s+BY|ORDER\s+BY|LIMIT|OFFSET|FOR\s+(UPDATE|VIEW|REFERENCE)|WITH)\b/i
  if (whereIdx >= 0) {
    const endIdx = topLevelIndex(rest, clauseEnd, whereIdx + 5)
    const where = rest.slice(whereIdx + 5, endIdx < 0 ? undefined : endIdx)
    for (const m of where.matchAll(comparison)) {
      const before = where.slice(0, m.index).trimEnd()
      if (before.endsWith(':')) continue
      add(m[1], restOffset + whereIdx + 5 + m.index!, 'filter')
    }
  }
  for (const clause of [/ORDER\s+BY\s/i, /GROUP\s+BY\s/i]) {
    const idx = topLevelIndex(rest, clause)
    if (idx < 0) continue
    const head = rest.slice(idx).match(clause)![0]
    const endIdx = topLevelIndex(rest, /(LIMIT|OFFSET|FOR\s+(UPDATE|VIEW|REFERENCE)|HAVING|ORDER\s+BY)\b/i, idx + head.length)
    const body = rest.slice(idx + head.length, endIdx < 0 ? undefined : endIdx)
    let pos = idx + head.length
    for (const part of body.split(',')) {
      const token = part.trim().split(/\s+/)[0]
      add(token, restOffset + pos + part.indexOf(token), 'filter')
      pos += part.length + 1
    }
  }

  return {fields, object, objectOffset: fromIdx + 5}
}

function scanSoqlInto(result: ScanResult, file: string, text: string, soql: string, soqlIndex: number, source: RefSource) {
  const parsed = parseSoql(soql)
  if (!parsed.object) return
  result.objects.push({file, line: lineAt(text, soqlIndex + (parsed.objectOffset ?? 0)), object: parsed.object})
  for (const f of parsed.fields) {
    result.fields.push({field: f.name, file, line: lineAt(text, soqlIndex + f.offset), object: parsed.object, source, usage: f.usage})
  }
}

export function scanApex(file: string, source: string): ScanResult {
  const text = stripComments(source)
  const result: ScanResult = {fields: [], objects: []}

  // Inline SOQL: [SELECT ... ]
  for (const m of text.matchAll(/\[\s*(SELECT\b[^\]]*)\]/gi)) {
    scanSoqlInto(result, file, text, m[1], m.index! + m[0].indexOf(m[1]), 'soql')
  }
  // Dynamic SOQL with a literal string: Database.query('SELECT ...')
  for (const m of text.matchAll(/Database\.(?:query|countQuery|getQueryLocator)\s*\(\s*'((?:[^'\\]|\\.)*)'/gi)) {
    scanSoqlInto(result, file, text, m[1], m.index! + m[0].indexOf(m[1]), 'soql')
  }

  // Typed variables: `Account acc =`, `for (Account a : ...)`, method params.
  const varTypes = new Map<string, string>()
  for (const m of text.matchAll(/\b([A-Za-z][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?=[=;,:)])/g)) {
    if (isSObjectName(m[1])) varTypes.set(m[2].toLowerCase(), m[1])
  }
  const pushRef = (object: string, field: string, index: number, usage: RefUsage) => {
    result.fields.push({field, file, line: lineAt(text, index), object, source: 'apex', usage})
  }
  for (const m of text.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z0-9_]+__c)\b(\s*=(?!=))?/g)) {
    const [, owner, field, assign] = m
    const usage: RefUsage = assign ? 'write' : 'read'
    const prefix = text.slice(Math.max(0, m.index! - 7), m.index!)
    const schemaPrefixed = /Schema\.$/.test(prefix)
    // A declared variable wins over an sObject of the same name: Apex is case-insensitive, so `account.X__c = 1`
    // on `Account account` is a write through the variable, not a schema token.
    const type = schemaPrefixed ? undefined : varTypes.get(owner.toLowerCase())
    if (type) {
      pushRef(type, field, m.index!, usage)
      continue
    }
    // Schema token, e.g. Account.Is_VIP__c or Schema.Account.Is_VIP__c
    if (isSObjectName(owner)) pushRef(owner, field, m.index!, 'read')
  }
  // Constructor assignments: new Account(Is_VIP__c = true)
  for (const m of text.matchAll(/new\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)/g)) {
    if (!isSObjectName(m[1])) continue
    for (const a of m[2].matchAll(/([A-Za-z0-9_]+)\s*=(?!=)/g)) {
      pushRef(m[1], a[1], m.index! + m[0].indexOf(m[2]) + a.index!, 'write')
    }
  }
  return result
}

export function scanFlow(file: string, xml: string): ScanResult {
  const result: ScanResult = {fields: [], objects: []}
  const startObject = xml.match(/<start>[\s\S]*?<object>([A-Za-z0-9_]+)<\/object>[\s\S]*?<\/start>/)?.[1]
  if (startObject) {
    for (const m of xml.matchAll(/\$Record(?:__Prior)?\.([A-Za-z0-9_]+)/g)) {
      result.fields.push({field: m[1], file, line: lineAt(xml, m.index!), object: startObject, source: 'flow', usage: 'read'})
    }
  }
  for (const m of xml.matchAll(/<(recordLookups|recordUpdates|recordCreates|recordDeletes)>([\s\S]*?)<\/\1>/g)) {
    const [, kind, body] = m
    const bodyIndex = m.index! + m[0].indexOf(body)
    const object = body.match(/<object>([A-Za-z0-9_]+)<\/object>/)?.[1] ?? (/<inputReference>\$Record<\/inputReference>/.test(body) ? startObject : undefined)
    if (!object) continue
    result.objects.push({file, line: lineAt(xml, bodyIndex), object})
    for (const f of body.matchAll(/<(filters|inputAssignments|queriedFields|outputAssignments|sortField)>([\s\S]*?)<\/\1>/g)) {
      const [, element, inner] = f
      const field = element === 'queriedFields' || element === 'sortField' ? inner.trim() : inner.match(/<field>([A-Za-z0-9_]+)<\/field>/)?.[1]
      if (!field || !/^[A-Za-z0-9_]+$/.test(field)) continue
      const usage: RefUsage =
        element === 'filters' || element === 'sortField' ? 'filter' : element === 'inputAssignments' && kind !== 'recordLookups' ? 'write' : 'read'
      result.fields.push({field, file, line: lineAt(xml, bodyIndex + f.index!), object, source: 'flow', usage})
    }
  }
  return result
}

export function scanLwc(file: string, source: string): ScanResult {
  const result: ScanResult = {fields: [], objects: []}
  for (const m of source.matchAll(/@salesforce\/schema\/([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)/g)) {
    result.fields.push({field: m[2], file, line: lineAt(source, m.index!), object: m[1], source: 'lwc', usage: 'read'})
  }
  return result
}

export function scanFile(file: string, content: string): ScanResult {
  if (/\.(cls|trigger)$/i.test(file)) return scanApex(file, content)
  if (/\.flow-meta\.xml$/i.test(file)) return scanFlow(file, content)
  if (/\.(js|ts|html)$/i.test(file)) return scanLwc(file, content)
  return {fields: [], objects: []}
}

/** Merges results and drops exact duplicates (same object, field, file, line). */
export function mergeScans(scans: ScanResult[]): ScanResult {
  const fields = new Map<string, FieldRef>()
  const objects = new Map<string, ObjectRef>()
  for (const scan of scans) {
    for (const f of scan.fields) {
      const key = `${f.object}.${f.field}|${f.file}|${f.line}`.toLowerCase()
      const existing = fields.get(key)
      // Keep the most risk-relevant usage when a line both reads and filters on a field.
      if (!existing || (existing.usage !== 'filter' && f.usage === 'filter')) fields.set(key, f)
    }
    for (const o of scan.objects) objects.set(`${o.object}|${o.file}|${o.line}`.toLowerCase(), o)
  }
  return {fields: [...fields.values()], objects: [...objects.values()]}
}
