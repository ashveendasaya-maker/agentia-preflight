import {isSystemField} from '../../fieldguard/profile.js'
import {scanFile} from '../../fieldguard/references.js'
import {readRepoFile} from '../../lib/git.js'
import {isScannable} from '../../lib/metadata.js'
import {soqlString} from '../../lib/sf.js'
import {fieldsInChange, objectsInChange} from '../changes.js'
import {type Check, type DraftFinding, errorMessage, where} from './types.js'

const BUILTIN_TYPES = new Set(['database', 'system', 'schema', 'string', 'math', 'json', 'test', 'limits', 'userinfo', 'datetime', 'date', 'id', 'type', 'label', 'auth', 'http', 'url', 'crypto', 'encodingutil', 'messaging', 'approval', 'search'])

/** Finds `new Foo(` and `Foo.bar(` references to Apex classes. */
function apexClassRefs(source: string): Map<string, number> {
  const refs = new Map<string, number>()
  const lines = source.split('\n')
  lines.forEach((text, i) => {
    for (const m of text.matchAll(/\bnew\s+([A-Z][A-Za-z0-9_]*)\s*\(|\b([A-Z][A-Za-z0-9_]*)\.[a-zA-Z_][A-Za-z0-9_]*\s*\(/g)) {
      const name = m[1] ?? m[2]
      if (!BUILTIN_TYPES.has(name.toLowerCase()) && !refs.has(name)) refs.set(name, i + 1)
    }
  })
  return refs
}

function fieldFilePath(repoFiles: string[], object: string, field: string): string | undefined {
  const suffix = `objects/${object}/fields/${field}.field-meta.xml`.toLowerCase()
  return repoFiles.find((f) => f.toLowerCase().endsWith(suffix))
}

/**
 * Checks that everything the change relies on exists where it is going: referenced fields, objects and
 * Apex classes must be in the target org or in this story. Also catches deletions of fields that code
 * elsewhere in the repository still uses.
 */
export const dependencyCheck: Check = async ({changes, context, profiler, sf}) => {
  const findings: DraftFinding[] = []
  const target = context.target?.environmentName ?? context.targetOrg ?? 'the target org'
  const newFields = fieldsInChange(changes)
  const newObjects = objectsInChange(changes)

  // 1. Deleted fields that the rest of the repo still references.
  const deletedFields = changes.components.filter((c) => c.type === 'CustomField' && c.status === 'deleted')
  if (deletedFields.length > 0) {
    const changed = new Set(changes.files.map((f) => f.path))
    for (const file of changes.repoFiles.filter((f) => isScannable(f))) {
      const content = changes.sources.get(file) ?? (changed.has(file) ? undefined : readRepoFile(changes.root, file))
      if (!content) continue
      const refs = scanFile(file, content).fields
      for (const deleted of deletedFields) {
        const hit = refs.find((r) => `${r.object}.${r.field}`.toLowerCase() === deleted.name.toLowerCase())
        if (hit) {
          findings.push({
            check: 'dependencies',
            data: {component: deleted.name, referencedBy: file},
            detail: `This story deletes ${deleted.name}, but ${where(hit.file, hit.line)} still uses it. The deployment will fail on that file, or the code will break if it is already in ${target}.`,
            file: hit.file,
            fix: `Remove the reference to ${deleted.name} from ${hit.file}, or keep the field.`,
            line: hit.line,
            severity: 'red',
            title: `Deleted field ${deleted.name} is still referenced`,
          })
        }
      }
    }
  }

  if (!context.targetOrg || !profiler) {
    return {check: 'dependencies', findings, reason: 'No target org; only local dependency checks ran.', status: findings.length > 0 ? 'ran' : 'skipped'}
  }

  try {
    // 2. Referenced objects and fields exist in the target org or travel with this story.
    const seenObjects = new Set<string>()
    for (const ref of changes.scan.objects) {
      const key = ref.object.toLowerCase()
      if (seenObjects.has(key) || newObjects.has(key)) continue
      seenObjects.add(key)
      if (!(await profiler.describe(ref.object))) {
        findings.push({
          check: 'dependencies',
          data: {component: ref.object, type: 'CustomObject'},
          detail: `${where(ref.file, ref.line)} queries ${ref.object}, which does not exist in ${target} and is not part of this story.`,
          file: ref.file,
          fix: `Add the ${ref.object} object metadata to the story, or promote the story that creates it first.`,
          line: ref.line,
          severity: 'red',
          title: `Missing object ${ref.object} in ${target}`,
        })
      }
    }

    const seenFields = new Set<string>()
    for (const ref of changes.scan.fields) {
      const key = `${ref.object}.${ref.field}`.toLowerCase()
      if (seenFields.has(key) || isSystemField(ref.field)) continue
      seenFields.add(key)
      if (newFields.has(key) || newObjects.has(ref.object.toLowerCase())) continue
      if (!(await profiler.describe(ref.object))) continue // reported as a missing object above
      if (await profiler.field(ref.object, ref.field)) continue
      const local = fieldFilePath(changes.repoFiles, ref.object, ref.field)
      findings.push({
        check: 'dependencies',
        data: {component: `${ref.object}.${ref.field}`, localFile: local, type: 'CustomField'},
        detail: local
          ? `${where(ref.file, ref.line)} uses ${ref.object}.${ref.field}. The field exists in the repository (${local}) but not in ${target}, and it is not part of this story, so the deployment will fail.`
          : `${where(ref.file, ref.line)} uses ${ref.object}.${ref.field}, which does not exist in ${target} and is not part of this story, so the deployment will fail.`,
        file: ref.file,
        fix: local
          ? `Include ${local} in this story's commit (or promote the story that adds it first).`
          : `Create the field metadata (objects/${ref.object}/fields/${ref.field}.field-meta.xml), commit it to this story, or retrieve it from the source org with \`sf project retrieve start -m CustomField:${ref.object}.${ref.field}\`.`,
        line: ref.line,
        severity: 'red',
        title: `Missing field dependency ${ref.object}.${ref.field}`,
      })
    }

    // 3. Apex classes defined in the repo, referenced by the change, but absent from both the change and the target.
    const repoClasses = new Map<string, string>()
    for (const f of changes.repoFiles) {
      const m = f.match(/(?:^|\/)classes\/([^/]+)\.cls$/)
      if (m) repoClasses.set(m[1].toLowerCase(), m[1])
    }
    const changedClasses = new Set(changes.components.filter((c) => c.type === 'ApexClass' && c.status !== 'deleted').map((c) => c.name.toLowerCase()))
    const needed = new Map<string, {file: string; line: number}>()
    for (const [file, source] of changes.sources) {
      if (!/\.(cls|trigger)$/.test(file)) continue
      for (const [name, line] of apexClassRefs(source)) {
        const key = name.toLowerCase()
        if (repoClasses.has(key) && !changedClasses.has(key) && !needed.has(key)) needed.set(key, {file, line})
      }
    }
    if (needed.size > 0) {
      const names = [...needed.keys()].map((k) => repoClasses.get(k)!)
      const inOrg = await sf.query(`SELECT Name FROM ApexClass WHERE Name IN (${names.map(soqlString).join(', ')})`, context.targetOrg, {tooling: true})
      const present = new Set(inOrg.records.map((r) => String(r.Name).toLowerCase()))
      for (const [key, at] of needed) {
        if (present.has(key)) continue
        const name = repoClasses.get(key)!
        findings.push({
          check: 'dependencies',
          data: {component: name, type: 'ApexClass'},
          detail: `${where(at.file, at.line)} calls ${name}, which is in the repository but not in ${target} and not part of this story.`,
          file: at.file,
          fix: `Add ${name} to this story, or promote the story that introduces it first.`,
          line: at.line,
          severity: 'red',
          title: `Missing Apex class dependency ${name}`,
        })
      }
    }
  } catch (error) {
    return {check: 'dependencies', findings, reason: `Target org lookup failed: ${errorMessage(error)}`, status: 'error'}
  }

  if (findings.length === 0) {
    const count = changes.scan.fields.length + changes.scan.objects.length
    findings.push({
      check: 'dependencies',
      detail: `All ${count} object and field references in the change resolve in ${target} or in this story.`,
      severity: 'pass',
      title: 'All dependencies resolve',
    })
  }
  return {check: 'dependencies', findings, status: 'ran'}
}
