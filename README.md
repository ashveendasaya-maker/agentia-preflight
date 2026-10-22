# Agentia Preflight

**Score the risk of a promotion before it happens.** One Agentia CLI plugin that runs four checks against the
promotion target and returns a single **GREEN / AMBER / RED** verdict, with one line of reasoning and one fix
per finding.

```text
$ agentia preflight run

  PREFLIGHT RED   score 30/100  ·  US-247 — Renewal reminders for key accounts  →  UAT
Do not promote: 2 blocking finding(s) must be fixed first.

  Dependencies                       1 red
  Quality gates                      clear
  Job, promotion and test history    clear
  Field usage (Dead-Field Guard)     1 red

  DEP-001  RED  Missing field dependency Account.Renewal_Date__c        RenewalReminderService.cls:7
  FG-001   RED  Dead field Account.Is_Key_Account__c (0% checked)       RenewalReminderService.cls:9

  DEP-001 fix: Create the field metadata (objects/Account/fields/Renewal_Date__c.field-meta.xml), commit it to this story, ...
  FG-001 fix: Replace Is_Key_Account__c with Key_Account__c in .../RenewalReminderService.cls (line 9), then re-run preflight.
```

## Why

Promotions to UAT or production fail for two reasons that only show up afterwards:

1. **Broken dependencies and failed gates.** A field the code needs is not in the target, a governor-limit
   pattern slips through, the target was already unstable.
2. **Code built on fields that are empty in production.** It compiles, passes every static check, deploys,
   and then returns nothing, because no real record ever populates the field it filters on.

Nobody else checks the second one. Preflight's **Dead-Field Guard** profiles the target org's actual data
for every field the change relies on, and when a field is dead it suggests the similar field that real data
does use.

## The four checks

| Check | What it looks at | Data source |
| --- | --- | --- |
| `dependencies` | Fields, objects and Apex classes the change references must exist in the target org or travel with the story. Deleting a field that other code still uses is flagged too. | git diff + `sf sobject describe` / Tooling API on the target |
| `quality-gates` | Copado organization health check; SOQL or DML inside loops; hardcoded record Ids; Apex classes with no test; missing project gate script. | Agentia host `organization.healthCheck` + static analysis of the changed Apex |
| `history` | Share of recent promotions into the target that failed; whether the story's last job failed; latest results of tests covering the change in the target org. | Agentia host `promotion.list`, `job.list` + `ApexTestResult` on the target |
| `field-usage` | **Dead-Field Guard.** Every field the changed Apex, SOQL, Flows and LWC read, write or filter on is profiled in the target: % of records populated (checked, for checkboxes) and when the newest value was last modified. Dead, stale and sparse fields are flagged with a suggested live replacement. | Aggregate SOQL through the `sf` CLI, cached for an hour |

### Scoring

- Any **red** finding → **RED**. The command exits 1, so it can gate `agentia cicd work submit`.
- Otherwise any **amber** → **AMBER**.
- Otherwise **GREEN**.
- A check that **could not run** (no target org, Copado unreachable) adds an amber "could not run" finding.
  An incomplete run is never GREEN.
- The 0–100 score (100 − 35 per red − 10 per amber) is for trend lines; the level is what gates.

Dead-field severity depends on how the field is used. Filtering on a dead field is **red**, because the
query silently matches nothing. Reading one is **amber**, because it shows blank data. Writing one is only
**info**: that's how a dead field comes back to life. Fields the story itself creates are not
profiled, since new fields are empty by definition.

## Install

Requires Node.js 22.12+, the [Agentia CLI](https://www.npmjs.com/package/@copado/agentia-cli) and the
[Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli) with the target org authorised.

```sh
git clone <this repo> agentia-preflight && cd agentia-preflight
npm install
npm run build
agentia plugins link .
```

Use it from a story repository (after `agentia cicd work set US-xxx`):

```sh
agentia preflight run                      # all four checks, target resolved from the story's pipeline
agentia preflight explain FG-001           # plain-English explanation + fix (add --ai for the Copado release agent)
agentia preflight report --format both     # .preflight/report.md and .preflight/report.html
agentia preflight report --slack           # Slack summary via SLACK_WEBHOOK_URL
agentia fieldguard scan -o uat -s Account  # which fields on Account real data actually uses
agentia fieldguard check -o uat            # just the dead-field check on the current change
```

### How the target is resolved

1. Active story (`workspace.current` → `work.getWorkItem`).
2. Its pipeline's connection out of the story's environment (`pipeline.get`) → destination environment.
3. That environment's org id (`environment.get`) → the matching `sf` CLI authorisation.

Override with `--target-environment <name>` or `--target-org <alias>`. The change set is `git diff <base>...HEAD`
plus uncommitted and untracked files, where `<base>` is `origin/<story base branch>` (override with `--base`).

### Use it with Claude Code (the skill)

Copy [`skills/preflight/SKILL.md`](skills/preflight/SKILL.md) to `.claude/skills/preflight/SKILL.md` in the
story repository (the demo setup does this). The skill makes the agent run preflight before every
submit, stop on RED, fix missing dependencies and swap dead fields for the suggested replacements, re-run
until it is no longer RED, and only then publish and submit through the Agentia CLI or MCP tools.

## How it uses Agentia extensibility

- **Commands.** Five oclif commands in two topics (`preflight`, `fieldguard`) built on `AgentiaCommand`. All
  of them support `--json`, spinners, and Agentia's error redaction.
- **Host API.** Ten reviewed host methods, declared in `agentia.requires`: `workspace.current`,
  `work.getWorkItem`, `pipeline.get`, `environment.get`, `environment.list`, `promotion.list`, `job.list`,
  `organization.healthCheck`, `ai.ask` and `format.table`. Preflight never sees credentials and never shells
  out to `agentia`.
- **Skill.** `skills/preflight/SKILL.md` wires preflight into the agent's submit flow.
- **MCP.** The agent applies fixes and resubmits with the built-in Agentia MCP tools (`agentia_work_get`,
  `agentia_work_publish`, `agentia_work_submit`).

Declared permissions (`agentia.permissions` in `package.json`):

- Runs the `git` and `sf` executables.
- Reads and writes files in the project only: it reads the repo and writes `.preflight/`.
- Network access only to `hooks.slack.com`, and only with `--slack`.
- Reads the `SLACK_WEBHOOK_URL` environment variable.

## Limitations

These are known, deliberate trade-offs:

- **Field references come from a regex scanner, not a full Apex parser.** It covers inline and literal
  dynamic SOQL, typed record variables, schema tokens, `new SObject(Field = …)`, Flow record elements and
  `$Record`, and LWC `@salesforce/schema` imports. It ignores relationship paths (`Account.Owner.Name`) and
  fields reached through untyped or collection variables.
- **"Last set" is an upper bound.** It is the `LastModifiedDate` of the newest record that holds a value, not
  field history.
- **Long text fields are estimated.** They cannot be filtered on, so their populated share is estimated from
  the 2,000 most recently modified records and marked with `*`.
- **Job history is matched by story name.** Jobs are tied to the story through the job name, because the
  host API does not expose job-to-story links. Promotion history is per target environment.
- **Copado Robotic Testing results are not read.** There is no host method for them yet; Apex test results
  come from the target org.

## Development

```sh
npm test         # build + 19 unit and end-to-end tests (fake Agentia host + fake org, real oclif commands and git)
npm run lint     # typecheck
```

Layout: `src/commands` (CLI), `src/preflight` (engine, checks, report), `src/fieldguard` (reference scanner,
profiler, dead-field logic), `src/lib` (git, sf, types), `demo/` (seedable demo org and story), `skills/`.

## Open source and licensing

- This project is released under the [MIT License](LICENSE).
- **Runtime dependencies:**
  - `cross-spawn` (MIT).
  - `@copado/agentia-plugin-sdk`, which is distributed by Copado under its own EULA. It is installed from
    npm and **not** included in this repository.
- **Dev dependencies:** `@oclif/core` (MIT), `oclif` (MIT), `typescript` (Apache-2.0), `shx` (MIT).
- The demo uses **made-up data only**. No client or third-party confidential information is in this repository.
