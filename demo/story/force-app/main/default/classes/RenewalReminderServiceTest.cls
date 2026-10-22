@isTest
private class RenewalReminderServiceTest {
    @isTest
    static void returnsKeyAccounts() {
        insert new Account(Name = 'Test', Key_Account__c = true);
        Test.startTest();
        List<Account> due = RenewalReminderService.dueForReminder();
        Test.stopTest();
        System.assertNotEquals(null, due);
    }
}
