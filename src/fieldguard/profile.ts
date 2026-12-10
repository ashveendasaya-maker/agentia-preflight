import fs from 'node:fs'
import path from 'node:path'

import {ensureIgnoredDir} from '../lib/git.js'
import {type SfClient, type SfDescribe, type SfField, isApiName} from '../lib/sf.js'

export type FieldProfile = {
  field: string
  /** True when the share was estimated from a sample (long text fields cannot be filtered on). */
  estimated: boolean
  label: string
  /**
   * LastModifiedDate of the most recently modified record that holds a value. It is an upper bound on when the
   * field was last set: if no record with a value has been touched in a year, nothing has set it in a year.
   */
  lastSetAt?: string
  object: string
  populated: number
  /** Populated share, 0–100. For checkboxes this is the share of records where the box is checked. */
  populatedPct: number
  profiledAt: string
  total: number
  type: string
}

/** Fields that are always set by the platform, so profiling them says nothing. */
const SYSTEM_FIELDS = new Set(
  ['id', 'createdbyid', 'createddate', 'isdeleted', 'lastmodifiedbyid', 'lastmodifieddate', 'lastreferenceddate', 'lastvieweddate', 'systemmodstamp', 'ownerid', 'name'],
)

export function isSystemField(name: string): boolean {
  return SYSTEM_FIELDS.has(name.toLowerCase())
}

/** Custom fields, plus standard fields that hold user-entered data (not ids, lookups or compound fields). */
export function isProfileable(field: SfField): boolean {
  if (field.custom) return true
  return !isSystemField(field.name) && !['address', 'location', 'id', 'reference'].includes(field.type)
}

type CacheFile = {describes: Record<string, {at: string; value: SfDescribe | null}>; profiles: Record<string, FieldProfile>}

/**
 * Profiles how much of an object's data actually uses each field, via aggregate SOQL through the `sf` CLI.
 * Results are cached per org under `.preflight/cache` so repeated preflight runs stay fast.
 */
export class FieldProfiler {
  private cache: CacheFile = {describes: {}, profiles: {}}
  private readonly cachePath?: string

  constructor(
    private readonly sf: SfClient,
    private readonly org: string,
    options: {cacheDir?: string; maxAgeMinutes?: number; refresh?: boolean} = {},
  ) {
    this.maxAgeMs = (options.maxAgeMinutes ?? 60) * 60_000
    if (options.cacheDir) {
      // The org alias or username only names the file: anything but letters, digits, _ . @ - becomes _, a
      // leading dot is not allowed, and the result must sit directly in cacheDir.
      const dir = path.resolve(options.cacheDir)
      const name = `fieldguard-${org.replace(/[^A-Za-z0-9_.@-]/g, '_').replace(/^\.+/, '_')}.json`
      const file = path.resolve(dir, name)
      if (path.dirname(file) !== dir || path.basename(file) !== name) throw new Error(`Unusable org name for the cache: ${org}`)
      this.cachePath = file
      if (!options.refresh) {
        try {
          const parsed = JSON.parse(fs.readFileSync(this.cachePath, 'utf8')) as Partial<CacheFile> | null
          if (parsed && typeof parsed.describes === 'object' && typeof parsed.profiles === 'object' && parsed.describes && parsed.profiles) {
            this.cache = {describes: parsed.describes, profiles: parsed.profiles}
          }
        } catch {
          // No cache yet, or an unreadable one: start empty.
        }
      }
    }
  }

  private readonly maxAgeMs: number

  async describe(object: string): Promise<SfDescribe | undefined> {
    if (!isApiName(object)) return undefined
    const key = object.toLowerCase()
    const cached = this.cache.describes[key]
    if (cached && this.fresh(cached.at)) return cached.value ?? undefined
    const value = await this.sf.describe(object, this.org)
    this.cache.describes[key] = {at: new Date().toISOString(), value: value ?? null}
    return value
  }

  async field(object: string, fieldName: string): Promise<SfField | undefined> {
    const describe = await this.describe(object)
    return describe?.fields.find((f) => f.name.toLowerCase() === fieldName.toLowerCase())
  }

  async profile(object: string, fieldName: string): Promise<FieldProfile | undefined> {
    const describe = await this.describe(object)
    const field = describe?.fields.find((f) => f.name.toLowerCase() === fieldName.toLowerCase())
    if (!describe || !field) return undefined
    // Names come from describe (live or cached); check them again because they go into SOQL as identifiers.
    if (!isApiName(describe.name) || !isApiName(field.name)) return undefined
    const key = `${describe.name}.${field.name}`.toLowerCase()
    const cached = this.cache.profiles[key]
    if (cached && this.fresh(cached.profiledAt)) return cached

    const objectName = describe.name
    const total = (await this.sf.query(`SELECT COUNT() FROM ${objectName}`, this.org)).totalSize
    let populated = 0
    let lastSetAt: string | undefined
    let estimated = false

    if (total > 0) {
      if (field.filterable) {
        const condition = field.type === 'boolean' ? `${field.name} = true` : `${field.name} != null`
        const agg = await this.sf.query(`SELECT COUNT(Id) n, MAX(LastModifiedDate) m FROM ${objectName} WHERE ${condition}`, this.org)
        const row = agg.records[0] ?? {}
        populated = Number(row.n ?? 0)
        lastSetAt = typeof row.m === 'string' ? row.m : undefined
      } else {
        // Long text and rich text cannot appear in WHERE; estimate from the most recently modified records.
        estimated = true
        const sample = await this.sf.query(`SELECT ${field.name}, LastModifiedDate FROM ${objectName} ORDER BY LastModifiedDate DESC LIMIT 2000`, this.org)
        const filled = sample.records.filter((r) => r[field.name] !== null && r[field.name] !== undefined && r[field.name] !== '')
        populated = sample.records.length === 0 ? 0 : Math.round((filled.length / sample.records.length) * total)
        lastSetAt = filled[0]?.LastModifiedDate as string | undefined
      }
    }

    const result: FieldProfile = {
      estimated,
      field: field.name,
      label: field.label,
      lastSetAt,
      object: objectName,
      populated,
      populatedPct: total === 0 ? 0 : Math.round((populated / total) * 1000) / 10,
      profiledAt: new Date().toISOString(),
      total,
      type: field.type,
    }
    this.cache.profiles[key] = result
    return result
  }

  save(): void {
    if (!this.cachePath) return
    fs.mkdirSync(path.dirname(this.cachePath), {recursive: true})
    // fieldguard commands can run before any `preflight run`, so keep the org data out of git here too.
    ensureIgnoredDir(path.dirname(this.cachePath))
    fs.writeFileSync(this.cachePath, JSON.stringify(this.cache, null, 2))
  }

  private fresh(at: string): boolean {
    return Date.now() - Date.parse(at) < this.maxAgeMs
  }
}
