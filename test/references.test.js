import assert from 'node:assert/strict'
import {test} from 'node:test'

import {parseSoql, scanApex, scanFlow, scanLwc} from '../dist/fieldguard/references.js'

const pick = (refs) => refs.map((r) => `${r.object}.${r.field}:${r.usage}`).sort()

test('parseSoql reads select, where and order fields and skips relationships and subqueries', () => {
  const q = parseSoql(
    "SELECT Id, Name, Owner.Name, COUNT(Amount__c) total, (SELECT Id FROM Contacts) FROM Account WHERE Is_Key_Account__c = true AND Industry IN :inds ORDER BY Renewal_Date__c DESC LIMIT 10",
  )
  assert.equal(q.object, 'Account')
  assert.deepEqual(q.fields.map((f) => `${f.name}:${f.usage}`), [
    'Id:read',
    'Name:read',
    'Amount__c:read',
    'Is_Key_Account__c:filter',
    'Industry:filter',
    'Renewal_Date__c:filter',
  ])
})

test('parseSoql ignores bind variables on the right-hand side', () => {
  const q = parseSoql('SELECT Id FROM Contact WHERE AccountId = :acc.Id AND Email != null')
  assert.deepEqual(q.fields.map((f) => f.name), ['Id', 'AccountId', 'Email'])
})

test('scanApex finds inline SOQL, dynamic SOQL, typed record access, schema tokens and constructor writes', () => {
  const src = `public with sharing class RenewalService {
  // [SELECT Ignored__c FROM Account] in a comment must not count
  public static List<Account> dueAccounts() {
    return [
      SELECT Id, Name, Renewal_Date__c
      FROM Account
      WHERE Is_Key_Account__c = true
    ];
  }
  public static void stamp(Account acc) {
    acc.Last_Reminder__c = Date.today();
    if (acc.Region__c == 'EMEA') {}
    Schema.SObjectField f = Account.Tier__c;
    Contact c = new Contact(LastName = 'x', Renewal_Owner__c = true);
    List<Opportunity> opps = Database.query('SELECT Id FROM Opportunity WHERE Stage_Hint__c != null');
  }
}`
  const result = scanApex('classes/RenewalService.cls', src)
  assert.deepEqual(pick(result.fields), [
    'Account.Id:read',
    'Account.Is_Key_Account__c:filter',
    'Account.Last_Reminder__c:write',
    'Account.Name:read',
    'Account.Region__c:read',
    'Account.Renewal_Date__c:read',
    'Account.Tier__c:read',
    'Contact.LastName:write',
    'Contact.Renewal_Owner__c:write',
    'Opportunity.Id:read',
    'Opportunity.Stage_Hint__c:filter',
  ])
  const filter = result.fields.find((f) => f.field === 'Is_Key_Account__c')
  assert.equal(filter.line, 7, 'line numbers survive multi-line SOQL')
  assert.ok(!result.fields.some((f) => f.field === 'Ignored__c'))
  assert.deepEqual([...new Set(result.objects.map((o) => o.object))].sort(), ['Account', 'Opportunity'])
})

test('scanApex treats a variable named like an sObject as the variable, not a schema token', () => {
  const src = `public class Stamp {
  public static void run(Contact contact) {
    Account account = new Account();
    account.Is_Key_Account__c = true;
    Object o = contact.Legacy__c;
    Schema.SObjectField f = Schema.Account.Tier__c;
  }
}`
  assert.deepEqual(pick(scanApex('classes/Stamp.cls', src).fields), ['Account.Is_Key_Account__c:write', 'Account.Tier__c:read', 'Contact.Legacy__c:read'])
})

test('scanFlow resolves $Record, lookups, updates and filters', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
  <decisions><rules><conditions><leftValueReference>$Record.Is_Key_Account__c</leftValueReference></conditions></rules></decisions>
  <recordLookups>
    <name>Get_Contacts</name>
    <filters><field>Renewal_Owner__c</field><operator>EqualTo</operator></filters>
    <object>Contact</object>
    <queriedFields>Email</queriedFields>
  </recordLookups>
  <recordUpdates>
    <name>Stamp</name>
    <inputAssignments><field>Last_Reminder__c</field></inputAssignments>
    <inputReference>$Record</inputReference>
  </recordUpdates>
  <start><object>Account</object><recordTriggerType>Update</recordTriggerType></start>
</Flow>`
  assert.deepEqual(pick(scanFlow('flows/Renewal.flow-meta.xml', xml).fields), [
    'Account.Is_Key_Account__c:read',
    'Account.Last_Reminder__c:write',
    'Contact.Email:read',
    'Contact.Renewal_Owner__c:filter',
  ])
})

test('scanLwc reads @salesforce/schema imports', () => {
  const js = "import TIER from '@salesforce/schema/Account.Tier__c';\nimport NAME from '@salesforce/schema/Account.Name';"
  assert.deepEqual(pick(scanLwc('lwc/tier/tier.js', js).fields), ['Account.Name:read', 'Account.Tier__c:read'])
})
