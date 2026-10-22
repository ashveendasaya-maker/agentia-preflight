import assert from 'node:assert/strict'
import {test} from 'node:test'

import {DEFAULT_THRESHOLDS, assessFields, similarity, verdictFor} from '../dist/fieldguard/check.js'
import {FieldProfiler} from '../dist/fieldguard/profile.js'
import {score} from '../dist/preflight/engine.js'
import {demoOrg} from './fake-org.js'

const ref = (field, usage = 'filter') => ({field, file: 'classes/X.cls', line: 3, object: 'Account', source: 'soql', usage})

test('profiler counts checked boxes, filled values, and the newest value', async () => {
  const profiler = new FieldProfiler(demoOrg(), 'uat')
  const dead = await profiler.profile('Account', 'is_key_account__c')
  assert.equal(dead.field, 'Is_Key_Account__c', 'canonical API name from describe')
  assert.equal(dead.total, 240)
  assert.equal(dead.populated, 0)
  assert.equal(dead.populatedPct, 0)
  const live = await profiler.profile('Account', 'Key_Account__c')
  assert.equal(live.populated, 60)
  assert.equal(live.populatedPct, 25)
  assert.match(live.lastSetAt, /^2026-0/)
})

test('verdicts: dead, stale, low, healthy, no-data', () => {
  const p = (populatedPct, lastSetAt, total = 100) => ({lastSetAt, populatedPct, total})
  const now = Date.parse('2026-10-22')
  assert.equal(verdictFor(p(0), DEFAULT_THRESHOLDS, now), 'dead')
  assert.equal(verdictFor(p(40, '2024-01-01'), DEFAULT_THRESHOLDS, now), 'stale')
  assert.equal(verdictFor(p(3, '2026-10-01'), DEFAULT_THRESHOLDS, now), 'low')
  assert.equal(verdictFor(p(80, '2026-10-01'), DEFAULT_THRESHOLDS, now), 'healthy')
  assert.equal(verdictFor(p(0, undefined, 0), DEFAULT_THRESHOLDS, now), 'no-data')
})

test('similarity matches renamed fields and ignores unrelated ones', () => {
  assert.ok(similarity({label: 'Is Key Account', name: 'Is_Key_Account__c'}, {label: 'Key Account', name: 'Key_Account__c'}) >= 0.9)
  assert.ok(similarity({label: 'Is Key Account', name: 'Is_Key_Account__c'}, {label: 'Industry', name: 'Industry'}) < 0.5)
})

test('assessFields flags the dead checkbox and suggests the live one', async () => {
  const profiler = new FieldProfiler(demoOrg(), 'uat')
  const [a] = await assessFields(profiler, [ref('Is_Key_Account__c')])
  assert.equal(a.verdict, 'dead')
  assert.deepEqual(a.suggestion && {field: a.suggestion.field, pct: a.suggestion.populatedPct}, {field: 'Key_Account__c', pct: 25})
})

test('assessFields reports fields that do not exist as missing and skips system fields', async () => {
  const profiler = new FieldProfiler(demoOrg(), 'uat')
  const results = await assessFields(profiler, [ref('Renewal_Date__c', 'read'), ref('Id', 'read'), ref('Name', 'read')])
  assert.deepEqual(results.map((r) => `${r.field}:${r.verdict}`), ['Renewal_Date__c:missing'])
})

test('score: any red blocks, ambers warn, otherwise green', () => {
  const f = (severity) => ({severity})
  assert.deepEqual(score([f('red'), f('amber'), f('pass')]).level, 'RED')
  assert.deepEqual(score([f('amber'), f('info')]).level, 'AMBER')
  assert.deepEqual(score([f('pass'), f('info')]), {counts: {amber: 0, info: 1, pass: 1, red: 0}, level: 'GREEN', score: 100})
  assert.equal(score([f('red'), f('red'), f('red')]).score, 0)
})
