// Made-up demo data only. 240 accounts: Key_Account__c is set on every 4th one,
// Is_Key_Account__c (the legacy field) is never set.
String[] industries = new String[]{'Technology', 'Retail', 'Manufacturing', 'Healthcare'};
List<Account> accounts = new List<Account>();
for (Integer i = 1; i <= 240; i++) {
    accounts.add(new Account(
        Name = 'Preflight Demo ' + String.valueOf(i).leftPad(3, '0'),
        Industry = industries[Math.mod(i, 4)],
        Key_Account__c = Math.mod(i, 4) == 0,
        Is_Key_Account__c = false
    ));
}
insert accounts;
System.debug('Inserted ' + accounts.size() + ' demo accounts');
