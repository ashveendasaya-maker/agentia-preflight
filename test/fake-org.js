/**
 * An in-memory Salesforce org that answers the handful of SOQL shapes Preflight issues, so tests exercise the
 * real profiler and checks without a network.
 */
export function fakeOrg({objects, records, apexClasses = [], testResults = [], orgs = []}) {
  const calls = []
  const rowsOf = (object) => records[object.toLowerCase()] ?? []
  const has = (row, field, type) => (type === 'boolean' ? row[field] === true : row[field] !== null && row[field] !== undefined && row[field] !== '')

  return {
    calls,
    async describe(sobject) {
      calls.push(`describe ${sobject}`)
      const o = objects[sobject.toLowerCase()]
      return o ? {fields: o.fields, name: o.name} : undefined
    },
    async listOrgs() {
      return orgs
    },
    async query(soql, _org, options = {}) {
      calls.push(soql)
      let m
      if ((m = soql.match(/^SELECT COUNT\(\) FROM (\w+)$/))) return {records: [], totalSize: rowsOf(m[1]).length}
      if ((m = soql.match(/^SELECT COUNT\(Id\) n, MAX\(LastModifiedDate\) m FROM (\w+) WHERE (\w+) (= true|!= null)$/))) {
        const type = m[3] === '= true' ? 'boolean' : 'other'
        const hits = rowsOf(m[1]).filter((r) => has(r, m[2], type))
        const max = hits.map((r) => r.LastModifiedDate).sort().at(-1) ?? null
        return {records: [{m: max, n: hits.length}], totalSize: 1}
      }
      if (options.tooling && (m = soql.match(/^SELECT Name FROM ApexClass WHERE Name IN \((.*)\)$/))) {
        const wanted = m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase())
        return {records: apexClasses.filter((n) => wanted.includes(n.toLowerCase())).map((Name) => ({Name})), totalSize: 0}
      }
      if (soql.startsWith('SELECT ApexClass.Name')) return {records: testResults, totalSize: testResults.length}
      throw new Error(`fake org cannot answer: ${soql}`)
    },
  }
}

const field = (name, type, extra = {}) => ({custom: name.endsWith('__c'), filterable: true, label: name.replace(/__c$/, '').replaceAll('_', ' '), name, type, ...extra})

/** The demo scenario: Is_Key_Account__c was replaced by Key_Account__c years ago and nobody sets it any more. */
export function demoOrg(extra = {}) {
  const accounts = Array.from({length: 240}, (_, i) => ({
    Industry: i % 3 === 0 ? 'Technology' : 'Retail',
    Is_Key_Account__c: false,
    Key_Account__c: i % 4 === 0,
    LastModifiedDate: `2026-0${(i % 9) + 1}-15T10:00:00.000+0000`,
    Name: `Account ${i}`,
  }))
  return fakeOrg({
    apexClasses: ['AccountSelector'],
    objects: {
      account: {
        fields: [
          field('Id', 'id'),
          field('Name', 'string'),
          field('Industry', 'picklist'),
          field('Description', 'textarea', {filterable: false}),
          field('Is_Key_Account__c', 'boolean', {label: 'Is Key Account'}),
          field('Key_Account__c', 'boolean', {label: 'Key Account'}),
        ],
        name: 'Account',
      },
    },
    orgs: [{alias: 'uat', orgId: '00D000000000UATAAA', username: 'admin@uat.example'}],
    records: {account: accounts},
    ...extra,
  })
}
