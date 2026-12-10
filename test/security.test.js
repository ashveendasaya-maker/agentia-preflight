/**
 * Regression tests for the hardening done after the Armis scan (November 2026): SOQL identifiers, file reads
 * that stay in the repo, the field-usage cache staying out of git, output limits and output escaping.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {test} from 'node:test'

import {FieldProfiler} from '../dist/fieldguard/profile.js'
import {plain} from '../dist/lib/command-support.js'
import {exec} from '../dist/lib/exec.js'
import {MAX_SOURCE_BYTES, readRepoFile} from '../dist/lib/git.js'
import {isApiName, soqlString} from '../dist/lib/sf.js'
import {loadRun} from '../dist/preflight/engine.js'
import {renderHtml, renderMarkdown, slackPayload} from '../dist/preflight/report.js'
import {mentionsWord} from '../dist/lib/text.js'
import {demoOrg} from './fake-org.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-sec-'))

test('isApiName accepts Salesforce names and refuses SOQL fragments', () => {
  for (const ok of ['Account', 'Key_Account__c', 'ns__Thing__c', 'Obj__mdt']) assert.ok(isApiName(ok), ok)
  for (const bad of ['', '1Account', 'Account WHERE Id != null', "Account'", 'Account;', 'a'.repeat(81), undefined]) {
    assert.ok(!isApiName(bad), String(bad))
  }
})

test('profiler never queries a name that is not an API name, even from a tampered cache', async () => {
  const cacheDir = tmp()
  const queries = []
  const org = demoOrg()
  const sf = {...org, describe: org.describe.bind(org), listOrgs: org.listOrgs?.bind(org), query: async (soql, ...rest) => (queries.push(soql), org.query(soql, ...rest))}
  const tampered = {
    describes: {account: {at: new Date().toISOString(), value: {fields: [{custom: true, filterable: true, label: 'X', name: 'X__c', type: 'string'}], name: 'Account WHERE Id != null'}}},
    profiles: {},
  }
  fs.writeFileSync(path.join(cacheDir, 'fieldguard-uat.json'), JSON.stringify(tampered))
  const profiler = new FieldProfiler(sf, 'uat', {cacheDir})
  assert.equal(await profiler.profile('Account', 'X__c'), undefined)
  assert.equal(await profiler.describe('Account; DROP'), undefined)
  assert.deepEqual(queries, [])
})

test('profiler cache is git-ignored even when no preflight run created .preflight/.gitignore', async () => {
  const cacheDir = path.join(tmp(), '.preflight', 'cache')
  const profiler = new FieldProfiler(demoOrg(), 'uat', {cacheDir})
  await profiler.profile('Account', 'Key_Account__c')
  profiler.save()
  assert.equal(fs.readFileSync(path.join(cacheDir, '.gitignore'), 'utf8'), '*\n')
})

test('readRepoFile stays inside the repo, skips symlinks and oversized files', () => {
  const outside = tmp()
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret')
  const root = tmp()
  fs.writeFileSync(path.join(root, 'ok.cls'), 'public class Ok {}')
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link.cls'))
  fs.writeFileSync(path.join(root, 'big.cls'), Buffer.alloc(MAX_SOURCE_BYTES + 1, 'a'))
  assert.equal(readRepoFile(root, 'ok.cls'), 'public class Ok {}')
  assert.equal(readRepoFile(root, `../${path.basename(outside)}/secret.txt`), undefined)
  assert.equal(readRepoFile(root, path.join(outside, 'secret.txt')), undefined)
  assert.equal(readRepoFile(root, 'link.cls'), undefined)
  assert.equal(readRepoFile(root, 'big.cls'), undefined)
})

test('exec stops a command whose output passes the limit', async () => {
  await assert.rejects(exec(process.execPath, ['-e', 'process.stdout.write("x".repeat(5000))'], {maxOutputBytes: 1000}), /more than/)
  const ok = await exec(process.execPath, ['-e', 'process.stdout.write("hi")'], {maxOutputBytes: 1000})
  assert.equal(ok.stdout, 'hi')
})

test('HTML report escapes values loaded from last-run.json', () => {
  const evil = '"><script>alert(1)</script>'
  const result = {
    checks: [{check: 'dependencies', findings: [{check: 'dependencies', detail: 'd', id: evil, line: evil, severity: evil, title: 't'}], status: 'ran'}],
    context: {baseRef: 'main', notes: [], repoRoot: '/r'},
    counts: {amber: 0, info: 0, pass: 0, red: 1},
    generatedAt: '2026-12-09T00:00:00Z',
    level: evil,
    score: 50,
  }
  const page = renderHtml(result)
  assert.ok(!page.includes('<script>alert'), 'no raw script tag')
})

test('cache file name from the org alias stays inside the cache folder', () => {
  const cacheDir = tmp()
  for (const org of ['../../etc/passwd', '..', '.hidden', 'me@example.com', 'a/b\\c']) {
    const profiler = new FieldProfiler(demoOrg(), org, {cacheDir})
    profiler.save()
  }
  const names = fs.readdirSync(cacheDir).filter((n) => n !== '.gitignore')
  assert.equal(names.length, 5)
  for (const n of names) assert.match(n, /^fieldguard-[A-Za-z0-9_@-][A-Za-z0-9_.@-]*\.json$/)
})

test('Markdown report escapes the base ref and other outside text', () => {
  const result = {
    checks: [{check: 'dependencies', findings: [{check: 'dependencies', detail: '<img src=x onerror=alert(1)>', id: 'DEP-001', severity: 'red', title: 't'}], status: 'ran'}],
    context: {baseRef: 'main` | <b>x</b>\n| Injected | row', notes: ['<script>n</script>'], repoRoot: '/r'},
    counts: {amber: 0, info: 0, pass: 0, red: 1},
    generatedAt: '2026-12-10T00:00:00Z',
    level: 'RED',
    score: 50,
  }
  const md = renderMarkdown(result)
  assert.ok(!/<(img|script|b)\b/.test(md), 'no raw HTML')
  assert.ok(!md.includes('| Injected |'), 'no extra table row')
  const row = md.split('\n').find((l) => l.startsWith('| Compared against'))
  assert.equal((row.match(/(^|[^\\])\|/g) ?? []).length, 3, 'base ref stays in one table cell')
})

test('Markdown report neutralises links, images and HTML from outside text', () => {
  const evil = '[click](javascript:alert(1)) ![x](https://evil/x.png) <a href=x>a</a> & | `tick`'
  const result = {
    checks: [{check: 'dependencies', findings: [{check: 'dependencies', detail: evil, fix: 'run `sf x` then ' + evil, id: 'DEP-001', severity: 'red', title: evil}], status: 'ran'}],
    context: {baseRef: evil, notes: [evil], repoRoot: '/r', story: {name: evil}, targetOrg: evil},
    counts: {amber: 0, info: 0, pass: 0, red: 1},
    generatedAt: '2026-12-10T00:00:00Z',
    level: 'RED',
    score: 50,
  }
  const md = renderMarkdown(result)
  assert.ok(!/(^|[^\\])\[[^\]]*\]\(/m.test(md), 'no unescaped [text](url) link')
  assert.ok(!/<a\b/.test(md), 'no raw HTML')
  assert.ok(md.includes('run `sf x` then'), 'own code spans kept')
})

test('mentionsWord matches whole words and treats regex syntax literally', () => {
  assert.ok(mentionsWord('new RenewalService();', 'RenewalService'))
  assert.ok(!mentionsWord('new RenewalServiceTest();', 'RenewalService'))
  assert.ok(!mentionsWord('aaaa', 'a.*'))
  assert.ok(mentionsWord('x a.* y', 'a.*'))
  assert.ok(!mentionsWord('anything', ''))
})

test('soqlString escapes quotes and backslashes', () => {
  assert.equal(soqlString("O'Brien"), "'O\\'Brien'")
  assert.equal(soqlString('a\\'), "'a\\\\'")
  assert.equal(soqlString("\\' OR Name != null"), "'\\\\\\' OR Name != null'")
})

test('loadRun ignores a last-run.json that is not a run', () => {
  const root = tmp()
  fs.mkdirSync(path.join(root, '.preflight'))
  const file = path.join(root, '.preflight', 'last-run.json')
  for (const bad of ['not json', '[]', '{"level":"RED"}', JSON.stringify({checks: [{check: 'x', findings: [{id: 1}]}], context: {baseRef: 'm', notes: []}, counts: {amber: 0, info: 0, pass: 0, red: 0}, generatedAt: 'x', level: 'RED', score: 1})]) {
    fs.writeFileSync(file, bad)
    assert.equal(loadRun(root), undefined, bad)
  }
  const good = {checks: [{check: 'dependencies', findings: [{check: 'dependencies', detail: 'd', id: 'DEP-001', severity: 'red', title: 't'}], status: 'ran'}], context: {baseRef: 'main', notes: [], repoRoot: root}, counts: {amber: 0, info: 0, pass: 0, red: 1}, generatedAt: 'x', level: 'RED', score: 50}
  fs.writeFileSync(file, JSON.stringify(good))
  assert.deepEqual(loadRun(root), good)
})

test('Slack summary escapes outside text so it cannot add links or mentions', () => {
  const evil = '<https://evil.example|click> <!channel> & more'
  const result = {checks: [{check: 'dependencies', findings: [{check: 'dependencies', detail: 'd', fix: evil, id: 'DEP-001', severity: 'red', title: evil}], status: 'ran'}], context: {baseRef: 'm', notes: [], repoRoot: '/r', story: {name: evil}}, counts: {amber: 0, info: 0, pass: 0, red: 1}, generatedAt: 'x', level: 'RED', score: 50}
  const json = JSON.stringify(slackPayload(result))
  assert.ok(!json.includes('<https://evil') && !json.includes('<!channel>'))
  assert.ok(json.includes('&lt;!channel&gt;'))
})

test('plain strips control characters but keeps newlines and tabs', () => {
  assert.equal(plain('a\u001B[31mred\u0007\nb\tc'), 'a[31mred\nb\tc')
})
