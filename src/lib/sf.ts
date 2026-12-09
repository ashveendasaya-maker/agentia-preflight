import {exec} from './exec.js'

export type SfField = {
  custom: boolean
  filterable: boolean
  label: string
  name: string
  type: string
}

export type SfDescribe = {fields: SfField[]; name: string}

export type SfQueryResult = {records: Array<Record<string, unknown>>; totalSize: number}

export type SfOrg = {alias?: string; orgId: string; username: string}

/** The Salesforce operations Preflight needs. Commands use `SalesforceCli`; tests inject a fake. */
export interface SfClient {
  /** Returns undefined when the sObject does not exist in the org. */
  describe(sobject: string, org: string): Promise<SfDescribe | undefined>
  listOrgs(): Promise<SfOrg[]>
  query(soql: string, org: string, options?: {tooling?: boolean}): Promise<SfQueryResult>
}

type SfJson<T> = {message?: string; name?: string; result?: T; status: number}

export class SfCliError extends Error {
  constructor(message: string, readonly errorName?: string) {
    super(message)
    this.name = 'SfCliError'
  }
}

/** Talks to Salesforce through the `sf` CLI, so Preflight reuses the user's existing org authorizations. */
export class SalesforceCli implements SfClient {
  constructor(private readonly bin = 'sf') {}

  async describe(sobject: string, org: string): Promise<SfDescribe | undefined> {
    try {
      const result = await this.run<{fields: SfField[]; name: string}>(['sobject', 'describe', '--sobject', sobject, '--target-org', org])
      return {
        fields: result.fields.map((f) => ({custom: f.custom, filterable: f.filterable, label: f.label, name: f.name, type: f.type})),
        name: result.name,
      }
    } catch (error) {
      if (error instanceof SfCliError && /NOT_FOUND|INVALID_TYPE|not found|does not exist/i.test(`${error.errorName} ${error.message}`)) {
        return undefined
      }
      throw error
    }
  }

  async listOrgs(): Promise<SfOrg[]> {
    const result = await this.run<Record<string, Array<{alias?: string; orgId?: string; username?: string}>>>(['org', 'list'])
    const orgs: SfOrg[] = []
    for (const group of Object.values(result)) {
      if (!Array.isArray(group)) continue
      for (const org of group) {
        if (org.username && org.orgId) orgs.push({alias: org.alias, orgId: org.orgId, username: org.username})
      }
    }
    return orgs
  }

  async query(soql: string, org: string, options: {tooling?: boolean} = {}): Promise<SfQueryResult> {
    const args = ['data', 'query', '--query', soql, '--target-org', org]
    if (options.tooling) args.push('--use-tooling-api')
    const result = await this.run<{records?: Array<Record<string, unknown>>; totalSize?: number}>(args)
    return {records: result.records ?? [], totalSize: result.totalSize ?? 0}
  }

  private async run<T>(args: string[]): Promise<T> {
    const {stdout, stderr} = await exec(this.bin, [...args, '--json'], {timeoutMs: 180_000})
    let parsed: SfJson<T>
    try {
      parsed = JSON.parse(stdout) as SfJson<T>
    } catch {
      throw new SfCliError(`sf ${args.slice(0, 2).join(' ')} returned no JSON: ${(stderr || stdout).trim().slice(0, 300)}`)
    }
    if (parsed.status !== 0 || parsed.result === undefined) {
      throw new SfCliError(parsed.message ?? `sf ${args.slice(0, 2).join(' ')} failed`, parsed.name)
    }
    return parsed.result
  }
}

/** Salesforce Ids compare case-sensitively on their first 15 characters. */
export function sameOrgId(a?: string, b?: string): boolean {
  return Boolean(a && b && a.slice(0, 15) === b.slice(0, 15))
}

/**
 * True for a Salesforce API name (Account, Key_Account__c, ns__Thing__c). Object and field names are placed
 * into SOQL as identifiers, which cannot be quoted, so anything else must be refused before it reaches a query.
 */
export function isApiName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z]\w{0,79}$/.test(value)
}

/** Escapes a value for a single-quoted SOQL string literal. */
export function soqlString(value: string): string {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
}
