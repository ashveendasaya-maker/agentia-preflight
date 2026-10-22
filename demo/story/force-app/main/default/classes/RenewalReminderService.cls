/**
 * US-247: send renewal reminders to key accounts.
 */
public with sharing class RenewalReminderService {
    public static List<Account> dueForReminder() {
        return [
            SELECT Id, Name, Renewal_Date__c
            FROM Account
            WHERE Is_Key_Account__c = true
            ORDER BY Renewal_Date__c
        ];
    }
}
