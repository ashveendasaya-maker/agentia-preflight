# Creates the demo story repository: a baseline on main (what is already in the target org) and the
# feature/US-247 branch with the story's change, plus the preflight skill for Claude Code.
#   .\setup-demo.ps1 -Path ..\..\preflight-demo-repo
# To demo against a real Copado pipeline instead, copy demo\story\force-app into your story branch of the
# pipeline's repository and run `agentia cicd work set US-xxx` there.
param([string]$Path = (Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'preflight-demo-repo'))
$ErrorActionPreference = 'Stop'
# The demo repo may only be created inside the folder that holds this plugin's checkout (the default puts it next
# to the checkout). Resolve the full path first, relative to the current location, then check it before writing.
$BasePath = [System.IO.Path]::GetFullPath((Split-Path (Split-Path $PSScriptRoot -Parent) -Parent)).TrimEnd('\', '/')
$ResolvedPath = [System.IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)).TrimEnd('\', '/')
if (-not $ResolvedPath.StartsWith($BasePath + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "The demo repo must be created inside $BasePath (got $ResolvedPath)"
}
$PluginRoot = [System.IO.Path]::GetFullPath((Split-Path $PSScriptRoot -Parent)).TrimEnd('\', '/')
if ($ResolvedPath -eq $PluginRoot -or $ResolvedPath.StartsWith($PluginRoot + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "The demo repo must not be inside the plugin checkout ($PluginRoot)"
}
if ((Test-Path -LiteralPath $ResolvedPath) -and (Get-ChildItem -LiteralPath $ResolvedPath -Force | Select-Object -First 1)) { throw "$ResolvedPath is not empty" }
New-Item -ItemType Directory -Force -Path $ResolvedPath | Out-Null
$Path = $ResolvedPath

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
