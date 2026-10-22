---
name: preflight
description: Use before submitting, promoting or deploying a Copado user story (agentia cicd work submit, work done, cloud promote, "ship US-123 to UAT"). Runs agentia preflight to score promotion risk, blocks on RED, and fixes missing dependencies and dead-field references before resubmitting.
---

# Agentia Preflight

Preflight is the gate a story passes through before it is promoted. It checks four things against the
promotion target and returns one verdict: **GREEN**, **AMBER** or **RED**.

| Check | Catches |
| --- | --- |
| `dependencies` | Fields, objects and Apex classes the change uses that are not in the target org and not in the story; deleted fields still referenced elsewhere |
| `quality-gates` | Copado org health check failures, SOQL/DML in loops, hardcoded record Ids, classes with no test |
| `history` | Unstable target (recent promotions failing), the story's last job failed, related tests failing in the target |
| `field-usage` | Dead-Field Guard: code that reads or filters on a field real records in the target never populate |

## Rule: preflight before every submit

Whenever the user asks to submit, promote, deploy or "ship" a story, run preflight **first**, before
`agentia cicd work submit`, `work submit --done|--deploy`, `work done` or `cloud promote` (or the matching
MCP tools such as `agentia_work_submit`):

```sh
agentia preflight run --json
```

The command exits 1 on RED. Parse `result.level` and `result.checks[].findings[]` from the JSON.
Each finding has `id`, `severity` (`red`, `amber`, `info`, `pass`), `title`, `detail`, `file`, `line`, `fix`,
and for dead fields `data.replacement`.

## What to do with the verdict

**RED: stop.** Do not submit. Tell the user the story is blocked and list each red finding in one line
(id, title, file:line). Then fix them:

- **Missing field dependency** (`DEP-…`, `Missing field dependency Obj.Field__c`): if `data.localFile` is set,
  the field already exists in the repo; include it in the story's commit. Otherwise create
  `force-app/main/default/objects/<Obj>/fields/<Field>.field-meta.xml` (ask the user for the type if it is not
  obvious from the code), or retrieve it from the source org with
  `sf project retrieve start -m CustomField:<Obj>.<Field>`. Grant field access in the story's permission set
  when the project keeps one.
- **Dead field** (`FG-…`, `Dead field Obj.Field__c`): when `data.replacement` is present, replace the dead
  field with the suggested one at the reported file and lines. Keep the same semantics; for a checkbox
  filter `Dead__c = true` becomes `Replacement__c = true`. Tell the user which field you swapped and the
  populated share of each (`data.populatedPct`, `data.replacementPct`). If there is no replacement, do not
  guess. Ask the user which field holds this data.
- **Missing Apex class / object**: add it to the story, or tell the user which story must be promoted first.
- **Deleted field still referenced**: remove the reference or keep the field; ask the user which.
- **Last job failed**: read the log with `agentia cicd job log get <jobId>` and fix the cause.

For any finding you do not understand, run `agentia preflight explain <id>`.

After fixing: commit with git (`git add` + `git commit -m "<story> fix preflight findings"`), then
**run `agentia preflight run --json` again**. Repeat until the level is no longer RED. Then publish and
submit as usual (`agentia cicd work publish --json`, `agentia cicd work submit --json`).

**AMBER: proceed only with the user's agreement.** Summarise the amber findings and ask whether to fix them
first or submit as is. Do not decide on the user's behalf for production targets.

**GREEN: submit.** Mention the score in one line and continue with the submit the user asked for.

## Reporting

After a run the user may want a readiness report:

```sh
agentia preflight report                 # Markdown at .preflight/report.md
agentia preflight report --format html   # self-contained HTML
agentia preflight report --slack         # needs SLACK_WEBHOOK_URL
```

## Guardrails

- Never skip preflight because a previous run was green; the change or the target may have moved.
- Never edit `.preflight/last-run.json` or present a verdict you did not get from a real run.
- `--offline` skips Copado checks; use it only when the user says Copado is unreachable, and say the verdict
  is partial.
- Field profiling reads record counts from the target org through the Salesforce CLI. If the target org is
  not authorised, `preflight run` says so in `notes`; ask the user to run `sf org login web --alias <alias>`
  or to pass `--target-org`.
- `agentia fieldguard check` runs only the dead-field check; `agentia fieldguard scan -o <org> -s <Object>`
  profiles an object's fields when the user asks which fields are actually used.
