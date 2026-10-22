import {type ChangedFile, allFiles, changedFiles, readRepoFile} from '../lib/git.js'
import {type Component, classify, isScannable} from '../lib/metadata.js'
import {type ScanResult, mergeScans, scanFile} from '../fieldguard/references.js'

export type ChangeSet = {
  /** Components touched by the change, with their git status. */
  components: Array<Component & {file: string; status: ChangedFile['status']}>
  files: ChangedFile[]
  /** Every file in the repository, for "does this exist locally" lookups. */
  repoFiles: string[]
  root: string
  /** Field and object references found in the changed source files. */
  scan: ScanResult
  /** Changed source, keyed by path, for checks that look at code patterns. */
  sources: Map<string, string>
}

export async function analyzeChanges(root: string, baseRef: string, includeUncommitted = true): Promise<ChangeSet> {
  const files = await changedFiles(root, baseRef, includeUncommitted)
  const components: ChangeSet['components'] = []
  const sources = new Map<string, string>()
  const scans: ScanResult[] = []
  for (const file of files) {
    const component = classify(file.path)
    if (component) components.push({...component, file: file.path, status: file.status})
    if (file.status === 'deleted' || !isScannable(file.path)) continue
    const content = readRepoFile(root, file.path)
    if (content === undefined) continue
    sources.set(file.path, content)
    scans.push(scanFile(file.path, content))
  }
  return {components, files, repoFiles: await allFiles(root), root, scan: mergeScans(scans), sources}
}

/** Custom fields that this change adds or modifies, keyed `object.field` in lower case. */
export function fieldsInChange(changes: ChangeSet): Set<string> {
  return new Set(
    changes.components.filter((c) => c.type === 'CustomField' && c.status !== 'deleted').map((c) => c.name.toLowerCase()),
  )
}

export function objectsInChange(changes: ChangeSet): Set<string> {
  return new Set(changes.components.filter((c) => c.type === 'CustomObject' && c.status !== 'deleted').map((c) => c.name.toLowerCase()))
}
