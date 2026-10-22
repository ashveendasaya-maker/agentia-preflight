# Demo runbook (5 minutes)

The story **US-247: Renewal reminders for key accounts** has two hidden problems:

- It selects and orders by `Account.Renewal_Date__c`, a field that is in neither the target org nor the
  story. That's a **missing dependency**, and the deployment would fail.
- It filters on `Is_Key_Account__c = true`. That legacy checkbox is on every Account but is checked on
  **0 of 240** records; the account team uses `Key_Account__c` (25% checked). That's a **dead field**: the
  code would deploy fine and silently email nobody.

All data is made up.

## One-time setup

1. **Target org.** Use a Salesforce Developer org that holds no client data, authorised in the Salesforce CLI:
   `sf org login web --alias preflight-uat`. If it is the destination of a Copado pipeline environment
   (for example UAT), Preflight finds it automatically from the story; otherwise pass `--target-org preflight-uat`.
2. **Seed it** with `.\seed-org.ps1 -TargetOrg preflight-uat` (or `./seed-org.sh preflight-uat`). This deploys
   the two checkbox fields and a permission set, assigns the permission set, and inserts 240 demo accounts.
   Check the result with `agentia fieldguard scan -o preflight-uat -s Account --custom-only`.
3. **Story repo.** Run `.\setup-demo.ps1 -Path ..\..\preflight-demo-repo`. It creates `main` (the baseline
   already in the target) and `feature/US-247` (the story change), with the preflight skill under
   `.claude/skills/`.
   - With a real Copado pipeline instead: copy `story/force-app` into the US-247 feature branch of the
     pipeline's repository, add the skill, and run `agentia cicd work set US-247` there.
4. Optional: `$env:SLACK_WEBHOOK_URL = 'https://hooks.slack.com/services/…'` for the Slack beat.

`fix/` holds a reference copy of the `Renewal_Date__c` field, in case the agent needs a nudge on camera.
`.\seed-org.ps1 -TargetOrg preflight-uat -Cleanup` deletes the demo accounts afterwards.

## The script

| Time | Beat | What to run or say |
| --- | --- | --- |
| 0:00–0:30 | The seeded story | Show `RenewalReminderService.cls`: it filters on `Is_Key_Account__c` and uses `Renewal_Date__c`. Show `agentia fieldguard scan -o preflight-uat -s Account --custom-only`: one field at 0%, the other at 25%. |
| 0:30–1:30 | The ask | In Claude Code, in the demo repo: **"ship US-247 to UAT"**. The skill makes the agent run `agentia preflight run --json` before any submit. |
| 1:30–2:30 | RED | Preflight returns **RED**: `DEP-001` missing field dependency, `FG-001` dead field with the suggested live replacement `Key_Account__c`. The agent stops and says why. |
| 2:30–3:30 | The fix | The agent creates `objects/Account/fields/Renewal_Date__c.field-meta.xml`, swaps `Is_Key_Account__c` for `Key_Account__c`, and commits. |
| 3:30–4:15 | GREEN | The agent re-runs preflight and gets **GREEN**, then publishes and submits through the Agentia CLI or MCP. Without a real Copado story, stop at GREEN and say so on camera. |
| 4:15–5:00 | Report and close | `agentia preflight report --format html --slack`: open `.preflight/report.html`, show the Slack message. Close on the five judging criteria. |

**Recording rule:** record the real session as it runs. Never present a scripted or edited verdict. If a take
goes wrong, re-seed (`-Cleanup`, then seed again) and record again.
