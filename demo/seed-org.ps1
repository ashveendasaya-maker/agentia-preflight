# Seeds a Salesforce Developer org (the promotion target) for the Preflight demo. Made-up data only.
#   .\seed-org.ps1 -TargetOrg preflight-uat            deploy fields + permission set, insert 240 demo accounts
#   .\seed-org.ps1 -TargetOrg preflight-uat -Cleanup   delete the demo accounts
param(
    # An sf alias or username: letters, digits and . _ @ + - only, so it can never be read as another option.
    [Parameter(Mandatory = $true)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._@+-]*$')][string]$TargetOrg,
    [switch]$Cleanup
)
$ErrorActionPreference = 'Stop'
$org = Join-Path $PSScriptRoot 'org'
Push-Location $org
try {
    if ($Cleanup) {
        sf apex run --file scripts/apex/cleanup.apex --target-org $TargetOrg
        if ($LASTEXITCODE -ne 0) { throw 'cleanup failed' }
        return
    }
    sf project deploy start --source-dir force-app --target-org $TargetOrg --wait 10
    if ($LASTEXITCODE -ne 0) { throw 'deploy failed' }
    # Already-assigned is fine on a re-run; any other failure stops the script.
    $assign = sf org assign permset --name Preflight_Demo --target-org $TargetOrg 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0 -and $assign -notmatch 'Duplicate PermissionSetAssignment|already assigned') {
        Write-Host $assign
        throw 'permission set assignment failed'
    }
    sf apex run --file scripts/apex/seed-accounts.apex --target-org $TargetOrg
    if ($LASTEXITCODE -ne 0) { throw 'seeding failed' }
    Write-Host "Seeded $TargetOrg. Check it with: agentia fieldguard scan -o $TargetOrg -s Account --custom-only"
} finally {
    Pop-Location
}
