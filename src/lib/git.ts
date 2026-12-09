import fs from 'node:fs'
import path from 'node:path'

import {exec} from './exec.js'

export type ChangeStatus = 'added' | 'deleted' | 'modified' | 'renamed'

export type ChangedFile = {
  /** Repository-relative path with forward slashes. */
  path: string
  status: ChangeStatus
}

async function git(args: string[], cwd: string): Promise<string> {
  const result = await exec('git', args, {cwd, timeoutMs: 60_000})
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim() || result.stdout.trim()}`)
  return result.stdout
}

export async function repoRoot(cwd: string): Promise<string> {
  return path.resolve((await git(['rev-parse', '--show-toplevel'], cwd)).trim())
}

export async function refExists(ref: string, cwd: string): Promise<boolean> {
  const result = await exec('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {cwd})
  return result.code === 0
}

/** Picks the first base ref that exists: the explicit one, then origin/<story base>, then common defaults. */
export async function resolveBaseRef(cwd: string, candidates: Array<string | undefined>): Promise<string | undefined> {
  const tried = new Set<string>()
  for (const candidate of [...candidates, 'origin/main', 'main', 'origin/master', 'master']) {
    if (!candidate || tried.has(candidate)) continue
    tried.add(candidate)
    if (await refExists(candidate, cwd)) return candidate
  }
  return undefined
}

function parseNameStatus(output: string): ChangedFile[] {
  const files: ChangedFile[] = []
  for (const line of output.split('\n')) {
    if (!line.trim()) continue
    const [code, ...paths] = line.split('\t')
    const letter = code[0]
    const filePath = paths.at(-1)!
    const status: ChangeStatus = letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : letter === 'R' ? 'renamed' : 'modified'
    files.push({path: filePath.replaceAll('\\', '/'), status})
  }
  return files
}

/**
 * Files changed on this branch since it left `baseRef`, plus uncommitted and untracked files.
 * Uncommitted work is included so preflight can run before the commit, not only after.
 */
export async function changedFiles(cwd: string, baseRef: string, includeUncommitted = true): Promise<ChangedFile[]> {
  const byPath = new Map<string, ChangedFile>()
  for (const file of parseNameStatus(await git(['diff', '--name-status', '-M', `${baseRef}...HEAD`], cwd))) {
    byPath.set(file.path, file)
  }
  if (includeUncommitted) {
    for (const file of parseNameStatus(await git(['diff', '--name-status', '-M', 'HEAD'], cwd))) {
      byPath.set(file.path, file)
    }
    for (const line of (await git(['ls-files', '--others', '--exclude-standard'], cwd)).split('\n')) {
      if (line.trim()) byPath.set(line.trim(), {path: line.trim(), status: 'added'})
    }
  }
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path))
}

/** Source files larger than this are skipped: metadata this big is generated, and reading it costs memory for nothing. */
export const MAX_SOURCE_BYTES = 2 * 1024 * 1024

/**
 * Reads a file the change set names. The path comes from git output, so it is resolved and must stay inside the
 * repo; symlinks are not followed (a branch could add one pointing at a file outside the repo).
 */
export function readRepoFile(root: string, relativePath: string): string | undefined {
  const base = path.resolve(root)
  const file = path.resolve(base, relativePath)
  if (path.isAbsolute(relativePath) || (file !== base && !file.startsWith(base + path.sep))) return undefined
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES) return undefined
    return fs.readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

/** Puts a `*` .gitignore in a folder Preflight writes, so its org data and reports never get committed. */
export function ensureIgnoredDir(dir: string): void {
  fs.mkdirSync(dir, {recursive: true})
  const ignore = path.join(dir, '.gitignore')
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n')
}

/** Every tracked and untracked file in the repo, for lookups such as "does this Apex class exist locally". */
export async function allFiles(cwd: string): Promise<string[]> {
  const out = await git(['ls-files', '--cached', '--others', '--exclude-standard'], cwd)
  return out.split('\n').map((l) => l.trim()).filter(Boolean)
}
