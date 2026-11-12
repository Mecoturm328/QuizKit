#Requires -Version 5.1
# Updates only an existing QuizKit Docker deployment. Never creates credentials or deletes volumes.
param([string]$ProjectName = '')
$ErrorActionPreference = 'Stop'
$quizkitDumpCreated = $false
$quizkitDbId = $null
$quizkitDbTemp = $null

function Invoke-QuizKitDocker {
    param([string[]]$Arguments)
    & docker @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed (exit $LASTEXITCODE). Review the output above; update stopped." }
}
function Invoke-QuizKitCompose {
    param([string[]]$Arguments)
    $prefix = @('compose')
    if ($ProjectName) { $prefix += @('-p', $ProjectName) }
    Invoke-QuizKitDocker -Arguments ($prefix + $Arguments)
}
function Get-QuizKitRunningContainer {
    param([string]$Service)
    $ids = @(Invoke-QuizKitCompose -Arguments @('ps', '-q', $Service)) | Where-Object { $_ -and $_.Trim() }
    if (@($ids).Count -ne 1) {
        throw "No single running $Service service in this Compose project. Use the ORIGINAL project folder. If deployed with -p, run .\update.ps1 -ProjectName ORIGINAL_NAME. No new database will be created."
    }
    $id = ([string](@($ids)[0])).Trim()
    if ($id -notmatch '^[a-fA-F0-9]+$') { throw 'Unexpected container ID; update stopped.' }
    $running = (Invoke-QuizKitDocker -Arguments @('inspect', '--format', '{{.State.Running}}', $id) | Out-String).Trim()
    if ($running -ne 'true') { throw "Original $Service container is not running. Start the existing deployment first." }
    return $id
}

Push-Location -LiteralPath $PSScriptRoot
try {
    if (-not (Test-Path -LiteralPath 'compose.yaml' -PathType Leaf)) { throw 'Original compose.yaml not found. Merge update files INTO the existing QuizKit folder.' }
    if (-not (Test-Path -LiteralPath '.env' -PathType Leaf)) { throw 'Original .env not found. Keep existing settings and database password; do not generate a new one.' }
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'Docker not found. This updater is for an existing Docker deployment only.' }
    Invoke-QuizKitDocker -Arguments @('compose', 'version') | Out-Null
    Invoke-QuizKitDocker -Arguments @('info') | Out-Null
    Invoke-QuizKitCompose -Arguments @('config', '--quiet') | Out-Null
    $quizkitWebId = Get-QuizKitRunningContainer -Service 'web'
    $quizkitDbId = Get-QuizKitRunningContainer -Service 'db'
    $quizkitDbUser = (Invoke-QuizKitDocker -Arguments @('exec', $quizkitDbId, 'printenv', 'POSTGRES_USER') | Out-String).Trim()
    $quizkitDbName = (Invoke-QuizKitDocker -Arguments @('exec', $quizkitDbId, 'printenv', 'POSTGRES_DB') | Out-String).Trim()
    if (-not $quizkitDbUser -or -not $quizkitDbName) { throw 'Original database parameters are missing; update stopped.' }
    $stamp = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
    $backup = Join-Path $PSScriptRoot "backups\update-$stamp"
    $quizkitDbTemp = "/tmp/quizkit-update-$stamp.dump"
    New-Item -ItemType Directory -Path $backup -ErrorAction Stop | Out-Null
    Write-Host 'Backing up the database, AI encryption key and deployment configuration first.'
    Copy-Item -LiteralPath '.env' -Destination (Join-Path $backup '.env')
    Copy-Item -LiteralPath 'compose.yaml' -Destination (Join-Path $backup 'compose.yaml')
    foreach ($override in @('compose.override.yaml', 'compose.override.yml')) {
        if (Test-Path -LiteralPath $override -PathType Leaf) { Copy-Item -LiteralPath $override -Destination (Join-Path $backup $override) }
    }
    @("Compose project argument: $ProjectName", "Original web: $quizkitWebId", "Original db: $quizkitDbId") | Set-Content -LiteralPath (Join-Path $backup 'deployment.txt') -Encoding UTF8
    $quizkitDumpCreated = $true
    Invoke-QuizKitDocker -Arguments @('exec', $quizkitDbId, 'pg_dump', '-U', $quizkitDbUser, '-d', $quizkitDbName, '-Fc', '-f', $quizkitDbTemp)
    Invoke-QuizKitDocker -Arguments @('exec', $quizkitDbId, 'chmod', '600', $quizkitDbTemp)
    Invoke-QuizKitDocker -Arguments @('exec', $quizkitDbId, 'pg_restore', '-l', $quizkitDbTemp) | Set-Content -LiteralPath (Join-Path $backup 'database-contents.txt') -Encoding UTF8
    # Binary dump is copied, never piped through PowerShell text redirection.
    Invoke-QuizKitDocker -Arguments @('cp', "$($quizkitDbId):$quizkitDbTemp", (Join-Path $backup 'database.dump'))
    if ((Get-Item -LiteralPath (Join-Path $backup 'database.dump')).Length -le 0) { throw 'Database backup is empty; update stopped.' }
    Invoke-QuizKitDocker -Arguments @('cp', "$($quizkitWebId):/app/data/master.key", (Join-Path $backup 'master.key'))
    if ((Get-Item -LiteralPath (Join-Path $backup 'master.key')).Length -ne 32) { throw 'Original encryption key length is invalid; update stopped.' }
    Write-Host "Backup completed: $backup"
    Write-Host 'Building the new web image while the original service remains running.'
    Invoke-QuizKitCompose -Arguments @('build', 'web')
    Invoke-QuizKitCompose -Arguments @('up', '-d', '--no-deps', 'web')
    $dbAfter = Get-QuizKitRunningContainer -Service 'db'
    if ($dbAfter -ne $quizkitDbId) { throw 'Database container differs from the pre-update instance. Check the original Compose project configuration.' }
    Write-Host 'Web updated. The original database container was preserved.'
    Write-Host "Keep the backup safe: $backup (contains database data and encryption key)."
    Write-Host 'Wait for startup, then refresh the browser. Check docker compose ps and docker compose logs --tail=50 web if needed.'
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($quizkitDumpCreated -and $quizkitDbId -and $quizkitDbTemp) {
        & docker exec $quizkitDbId rm -f $quizkitDbTemp 2>$null
        if ($LASTEXITCODE -ne 0) { Write-Warning "Temporary container dump could not be removed: $quizkitDbTemp. The backup folder remains intact." }
    }
    Pop-Location
}
