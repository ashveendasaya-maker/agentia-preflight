/**
 * End-to-end: runs the real oclif commands against a throwaway git repository, a fake Agentia host and a fake
 * Salesforce org. Walks the demo story: RED (missing dependency + dead field) → fix → GREEN → report.
 */
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {after, before, test} from 'node:test'
import {fileURLToPath} from 'node:url'

import FieldguardCheck from '../dist/commands/fieldguard/check.js'
import FieldguardScan from '../dist/commands/fieldguard/scan.js'
import PreflightExplain from '../dist/commands/preflight/explain.js'
import PreflightReport from '../dist/commands/preflight/report.js'
import PreflightRun from '../dist/commands/preflight/run.js'
import {runtime} from '../dist/lib/command-support.js'
import {demoOrg} from './fake-org.js'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOST_KEY = Symbol.for('copado.agentia.pluginHost')
let repo
let originalCwd

function fakeHost(overrides = {}) {
  return {
    ai: {ask: async ({prompt}) => ({agent: 'release', content: `AI says: ${prompt.split('\n').find((l) => l.startsWith('Finding:'))}`, followups: [], links: [], warnings: []})},
    apiVersion: 1,
    auth: {status: () => ({ai: {configured: true}, cicd: {configured: true}, crt: {configured: false}})},
    cliVersion: '1.1.0',
    environment: {get: async (id) => ({id, name: 'UAT', orgId: '00D000000000UAT'}), list: async () => []},
    format: {table: (cols, rows) => rows.map((r) => cols.map((c) => String(r[c.field] ?? '')).join(' | ')).join('\n')},
    getTransactionId: () => 'tx-test',
    job: {list: async () => []},
    organization: {healthCheck: async () => ({checks: [], summary: {fail: 0, pass: 4, total: 4, warn: 0}})},
    pipeline: {get: async (id) => ({connections: [{destinationEnvironment: {id: 'env-uat', name: 'UAT'}, sourceEnvironment: {id: 'env-dev', name: 'Dev'}}], id, name: 'Main'})},
    promotion: {list: async () => [{createdDate: new Date().toISOString(), destinationEnvironmentName: 'UAT', id: 'p1', name: 'P-1', status: 'Completed'}]},
    runWithTransaction: async (_opts, action) => action(),
    work: {getWorkItem: async () => ({id: 'a0X1', name: 'US-247', pipelineId: 'pipe-1', sourceEnvironmentName: 'Dev', title: 'Renewal reminders for key accounts'})},
    workspace: {current: async () => ({baseBranch: 'main', defaults: {}, workItemId: 'a0X1', workItemName: 'US-247'})},
    ...overrides,
  }
}

const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {cwd: repo, stdio: 'pipe'}).toString()
const write = (rel, content) => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), {recursive: true})
  fs.writeFileSync(path.join(repo, rel), content)
}
const run = (Command, argv) => Command.run([...argv, '--json'], pluginRoot)
const SRC = 'force-app/main/default'

const service = (filterField) => `public with sharing class RenewalReminderService {
    public static List<Account> dueForReminder() {
        return [
            SELECT Id, Name, Renewal_Date__c
            FROM Account
            WHERE ${filterField} = true
            ORDER BY Renewal_Date__c
        ];
    }
}
`

before(() => {
  originalCwd = process.cwd()
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-e2e-'))
  git('init', '-q', '-b', 'main')
  write(`${SRC}/classes/AccountSelector.cls`, 'public class AccountSelector { public static List<Account> all() { return [SELECT Id FROM Account]; } }\n')
  write(`${SRC}/classes/AccountSelectorTest.cls`, '@isTest private class AccountSelectorTest { @isTest static void t() { AccountSelector.all(); } }\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'baseline')
  git('checkout', '-q', '-b', 'feature/US-247')
  write(`${SRC}/classes/RenewalReminderService.cls`, service('Is_Key_Account__c'))
  write(`${SRC}/classes/RenewalReminderServiceTest.cls`, '@isTest private class RenewalReminderServiceTest { @isTest static void t() { RenewalReminderService.dueForReminder(); } }\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'US-247 renewal reminders')
  process.chdir(repo)
  globalThis[HOST_KEY] = fakeHost()
  runtime.sf = () => demoOrg()
})

after(() => {
  process.chdir(originalCwd)
  delete globalThis[HOST_KEY]
  fs.rmSync(repo, {force: true, recursive: true})
})

test('preflight run is RED with a missing field dependency and a dead-field filter', async () => {
  const result = await run(PreflightRun, [])
  assert.equal(result.level, 'RED')
  assert.equal(result.context.story.name, 'US-247')
  assert.equal(result.context.target.environmentName, 'UAT')
  assert.equal(result.context.targetOrg, 'uat', 'target org resolved from the environment org id')
  assert.equal(result.context.baseRef, 'main')

  const findings = result.checks.flatMap((c) => c.findings)
  const dep = findings.find((f) => f.id === 'DEP-001')
  assert.equal(dep.severity, 'red')
  assert.match(dep.title, /Missing field dependency Account\.Renewal_Date__c/)
  assert.equal(dep.line, 4)

  const fg = findings.find((f) => f.id === 'FG-001')
  assert.equal(fg.severity, 'red')
  assert.match(fg.title, /Dead field Account\.Is_Key_Account__c \(0% checked\)/)
  assert.equal(fg.data.replacement, 'Account.Key_Account__c')
  assert.equal(fg.data.replacementPct, 25)
  assert.match(fg.fix, /Replace Is_Key_Account__c with Key_Account__c/)

  assert.equal(process.exitCode, 1, 'RED exits non-zero so it can gate submit')
  process.exitCode = 0
  assert.ok(fs.existsSync(path.join(repo, '.preflight', 'last-run.json')))
})

test('preflight explain describes the dead field and its replacement; --ai asks the release agent', async () => {
  const {explanations} = await run(PreflightExplain, ['FG-001', '--ai'])
  assert.equal(explanations.length, 1)
  assert.match(explanations[0].text, /Suggested replacement: Account\.Key_Account__c \(25% populated\)/)
  assert.match(explanations[0].ai, /AI says: Finding: Dead field/)
})

test('fieldguard check reports the same dead field standalone', async () => {
  const {assessments, findings} = await run(FieldguardCheck, [])
  const dead = assessments.find((a) => a.field === 'Is_Key_Account__c')
  assert.equal(dead.verdict, 'dead')
  assert.equal(dead.suggestion.field, 'Key_Account__c')
  assert.equal(findings[0].severity, 'red')
  process.exitCode = 0
})

test('fieldguard scan profiles an object', async () => {
  const {profiles} = await run(FieldguardScan, ['--target-org', 'uat', '--object', 'Account', '--custom-only'])
  assert.deepEqual(profiles.map((p) => `${p.field}:${p.populatedPct}:${p.verdict}`).sort(), ['Is_Key_Account__c:0:dead', 'Key_Account__c:25:healthy'])
})

test('after the agent fixes both findings, preflight turns GREEN and the report is written', async () => {
  write(`${SRC}/classes/RenewalReminderService.cls`, service('Key_Account__c'))
  write(
    `${SRC}/objects/Account/fields/Renewal_Date__c.field-meta.xml`,
    '<?xml version="1.0" encoding="UTF-8"?>\n<CustomField xmlns="http://soap.sforce.com/2006/04/metadata"><fullName>Renewal_Date__c</fullName><label>Renewal Date</label><type>Date</type></CustomField>\n',
  )
  write('.agentia_quality_gates.sh', '#!/bin/sh\nagentia cicd work test apex -t "${AGENTIA_APEX_TEST_CLASSES}"\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'US-247 add Renewal_Date__c, use Key_Account__c')

  const result = await run(PreflightRun, [])
  const blocking = result.checks.flatMap((c) => c.findings).filter((f) => f.severity === 'red' || f.severity === 'amber')
  assert.deepEqual(blocking, [])
  assert.equal(result.level, 'GREEN')
  assert.equal(result.score, 100)
  assert.notEqual(process.exitCode, 1)

  const {files} = await run(PreflightReport, ['--format', 'both'])
  assert.equal(files.length, 2)
  const md = fs.readFileSync(files.find((f) => f.endsWith('.md')), 'utf8')
  assert.match(md, /# Preflight readiness report: 🟢 GREEN/)
  assert.match(md, /US-247 — Renewal reminders for key accounts/)
  const html = fs.readFileSync(files.find((f) => f.endsWith('.html')), 'utf8')
  assert.match(html, /<div class="badge GREEN">GREEN<\/div>/)
})

const unverified = (result) => result.checks.flatMap((c) => c.findings).filter((f) => / check (could not run|only partly ran|failed)$/.test(f.title)).map((f) => f.check).sort()

test('a clean change checked --offline is never GREEN: the Copado parts are unverified', async () => {
  const result = await run(PreflightRun, ['--offline', '--target-org', 'uat', '--base', 'main'])
  assert.equal(result.level, 'AMBER')
  assert.deepEqual(unverified(result), ['history', 'quality-gates'])
  process.exitCode = 0
})

test('a clean change is never GREEN when Copado is unreachable', async () => {
  const down = async () => {
    throw new Error('ECONNREFUSED')
  }
  globalThis[HOST_KEY] = fakeHost({job: {list: down}, organization: {healthCheck: down}, promotion: {list: down}})
  try {
    const result = await run(PreflightRun, [])
    assert.equal(result.level, 'AMBER')
    assert.deepEqual(unverified(result), ['history', 'quality-gates'])
    assert.match(result.checks.find((c) => c.check === 'quality-gates').reason, /ECONNREFUSED/)
  } finally {
    globalThis[HOST_KEY] = fakeHost()
    process.exitCode = 0
  }
})

test('without a known target environment, promotions into other environments are not judged', async () => {
  const failedElsewhere = [1, 2, 3].map((i) => ({createdDate: new Date().toISOString(), destinationEnvironmentName: 'PROD', id: `p${i}`, name: `P-${i}`, status: 'Failed'}))
  globalThis[HOST_KEY] = fakeHost({promotion: {list: async () => failedElsewhere}, workspace: {current: async () => ({baseBranch: 'main', defaults: {}})}})
  try {
    const result = await run(PreflightRun, ['--target-org', 'uat', '--check', 'history'])
    const titles = result.checks[0].findings.map((f) => f.title)
    assert.ok(!titles.some((t) => /Unstable target/.test(t)), titles.join('; '))
    assert.deepEqual(unverified(result), ['history'])
    assert.match(result.checks[0].reason, /target Copado environment is unknown/)
  } finally {
    globalThis[HOST_KEY] = fakeHost()
    process.exitCode = 0
  }
})

test('deleting a field that other code still uses is RED', async () => {
  write(`${SRC}/objects/Account/fields/Legacy_Score__c.field-meta.xml`, '<CustomField/>\n')
  write(`${SRC}/classes/ScoreReader.cls`, 'public class ScoreReader { public static Object read(Account a) { return a.Legacy_Score__c; } }\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'add legacy score')
  git('checkout', '-q', '-b', 'feature/US-300')
  // Branch off the commit above so the deletion is the only change.
  fs.rmSync(path.join(repo, `${SRC}/objects/Account/fields/Legacy_Score__c.field-meta.xml`))
  const result = await run(PreflightRun, ['--base', 'feature/US-247', '--check', 'dependencies'])
  const f = result.checks[0].findings.find((x) => /Deleted field/.test(x.title))
  assert.ok(f, 'deletion finding present')
  assert.equal(f.file, `${SRC}/classes/ScoreReader.cls`)
  assert.equal(result.level, 'RED')
  process.exitCode = 0
})

test('a run with checks that could not run is never GREEN', async () => {
  const result = await run(PreflightRun, ['--offline', '--base', 'main'])
  assert.equal(result.context.targetOrg, undefined)
  assert.notEqual(result.level, 'GREEN')
  const unverified = result.checks.flatMap((c) => c.findings).filter((f) => /could not run/.test(f.title)).map((f) => f.check)
  // dependencies still ran its local deletion check; history and field-usage need Copado or an org.
  assert.deepEqual(unverified.sort(), ['field-usage', 'history'])
  process.exitCode = 0
})

test('--offline runs without the Agentia host and says so', async () => {
  const result = await run(PreflightRun, ['--offline', '--target-org', 'uat', '--base', 'main'])
  assert.ok(result.context.notes.some((n) => /without the Agentia host/.test(n)))
  assert.equal(result.context.story, undefined)
  process.exitCode = 0
})
