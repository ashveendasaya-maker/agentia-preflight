# Creates the demo story repository: a baseline on main (what is already in the target org) and the
# feature/US-247 branch with the story's change, plus the preflight skill for Claude Code.
#   .\setup-demo.ps1 -Path ..\..\preflight-demo-repo
# To demo against a real Copado pipeline instead, copy demo\story\force-app into your story branch of the
# pipeline's repository and run `agentia cicd work set US-xxx` there.
param([string]$Path = (Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'preflight-demo-repo'))
$ErrorActionPreference = 'Stop'
if ((Test-Path $Path) -and (Get-ChildItem $Path -Force | Select-Object -First 1)) { throw "$Path is not empty" }
New-Item -ItemType Directory -Force $Path | Out-Null
$Path = (Resolve-Path $Path).Path

Copy-Item -Recurse (Join-Path $PSScriptRoot 'org\*') $Path
Set-Content -Path (Join-Path $Path '.gitignore') -Value ".sf/`n.sfdx/`n.preflight/`nnode_modules/" -Encoding utf8
git -C $Path init -q -b main
git -C $Path add -A
git -C $Path commit -q -m 'Baseline: fields already in the target org'

git -C $Path checkout -q -b feature/US-247
Copy-Item -Recurse -Force (Join-Path $PSScriptRoot 'story\*') $Path
$skill = Join-Path $Path '.claude\skills\preflight'
New-Item -ItemType Directory -Force $skill | Out-Null
Copy-Item (Join-Path (Split-Path $PSScriptRoot -Parent) 'skills\preflight\SKILL.md') $skill
git -C $Path add -A
git -C $Path commit -q -m 'US-247 renewal reminders for key accounts'

Write-Host "Demo repo ready at $Path (branch feature/US-247)."
Write-Host "Try: cd $Path; agentia preflight run --target-org <seeded-org> --base main"
