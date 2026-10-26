# Agentia Preflight: submission

## Written description

**Agentia Preflight scores the risk of a promotion before it happens.** It is one Agentia CLI plugin. A
story passes through `agentia preflight run` before promotion, and that one command runs four checks
against the promotion target. The result is a single GREEN / AMBER / RED verdict, with one line of
reasoning and one concrete fix per finding.

1. **Dependencies.** Every field, object and Apex class the change references must exist in the target
   org or travel with the story. Deleting a field that other code still uses is flagged too.
2. **Quality gates.** Copado's organization health check, SOQL and DML inside loops, hardcoded record Ids,
   and classes with no test.
3. **History.** Recent promotions into the target, the story's last job, and the latest results of tests
   covering the change in the target.
4. **Dead-Field Guard.** Every field the changed Apex, SOQL, Flows and LWC rely on is profiled against the
   target org's real data: share of records populated, and when a value was last set.

Dead-Field Guard is the part nobody else checks. Code built on a field that production never populates
compiles, passes every static check and deploys, then silently does nothing. Preflight catches that case
and suggests the similar field that real data does use. In the demo it finds a legacy checkbox that is
checked on 0 of 240 accounts, and points to its live replacement at 25%.

The plugin is built only on Agentia's extensibility surface:

- **Commands.** Five oclif commands on `AgentiaCommand` across two topics: `preflight run | report | explain`
  and `fieldguard scan | check`.
- **Host API.** Ten reviewed host methods: workspace, work item, pipeline, environment, promotion, job,
  health check, AI and table formatting. The plugin never handles credentials and never shells out to
  `agentia`.
- **Skill.** A Claude Code skill makes the agent run preflight before every submit, stop on RED, fix what
  it found, and re-run until it passes.
- **MCP.** The agent then publishes and submits with the built-in Agentia MCP tools.

The demo shows that whole loop live. The agent tries to ship, gets blocked, fixes the missing field and the
dead-field filter, and ships.

Reports come out as Markdown or self-contained HTML, with an optional Slack summary. `preflight explain`
gives a plain-English explanation of any finding, and `--ai` adds one from Copado's release agent.

## How it maps to the judging criteria

| Criterion | Evidence |
| --- | --- |
| Innovation | Dead-Field Guard checks production *data* rather than metadata, a failure class static checkers cannot see. It also suggests the replacement field from name, label and type similarity plus real fill rates. |
| Impact | Prevents failed promotions (missing dependencies, governor limits, unstable targets) and silently broken automations and reports (dead fields), in one pass before promotion. |
| Technical execution | One pipeline: four independent checks feed one scoring function. Target resolution goes story → pipeline → environment → org. An incomplete run is never GREEN. 19 unit and end-to-end tests run the real commands against git with a fake host and org. Profiling results are cached. |
| Use of Agentia extensibility | Five commands, ten host-API methods, the skill and MCP tools in one real workflow, with honest `agentia.permissions` declarations. |
| Presentation | One 5-minute story with a visible RED → fix → GREEN before/after, recorded as it runs. |

## Deck outline (6 slides)

1. **The problem.** Two ways promotions fail after the fact: broken dependencies, and code built on empty
   fields. Show the blank report.
2. **The idea.** One gate before every promotion: four checks, one verdict.
3. **Dead-Field Guard.** The 0% vs 25% fill-rate table from `fieldguard scan`, and the suggested replacement.
4. **How it works.** Architecture: git diff + Agentia host API + `sf` CLI → four checks → score → report,
   Slack and the skill.
5. **Live demo.** "Ship US-247 to UAT" → RED → agent fixes → GREEN → report.
6. **Built on Agentia.** Commands, host API, skill and MCP; limitations and next steps (Robotic Testing
   results once a host method exists, Flow formula parsing, field history).

## Before submitting

The things only you can do:

- [x] Seed a Developer org with made-up data (`demo/seed-org.ps1` or `demo/seed-org.sh`) and run the demo once end to end against it.
- [ ] Optional: create the US-247 story in a real Copado pipeline so the final submit happens on camera.
- [ ] Record the demo video from the real session (see `demo/README.md`).
- [x] Set the `author` field in `package.json` and the copyright line in `LICENSE` to the entrant's name.
- [x] Push to a **public** GitHub repository.
- [ ] Confirm you accept Copado's exclusive, perpetual license to the submission.
- [ ] Submit the repository, the video and this description by Oct 26, 2026.
