#Requires -Version 5.1
$ErrorActionPreference = 'Stop'

# This script lives in deploy\; compose.yaml and .env are in the project root above it.
$projectRoot = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $projectRoot
try {
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        throw 'Install and start Docker Desktop, then run this script again.'
    }
    & docker compose version
    if ($LASTEXITCODE -ne 0) { throw 'Docker Compose v2 is required.' }
    & docker info --format '{{.OSType}}'
    if ($LASTEXITCODE -ne 0) { throw 'Docker is not running. Start Docker Desktop first.' }

    $envPath = Join-Path $projectRoot '.env'
    if (-not (Test-Path -LiteralPath $envPath)) {
        $randomBytes = New-Object byte[] 24
        $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($randomBytes) } finally { $rng.Dispose() }
        $dbPassword = [System.BitConverter]::ToString($randomBytes).Replace('-', '').ToLowerInvariant()
        $content = "APP_PORT=8088`r`nBIND_ADDRESS=0.0.0.0`r`nPOSTGRES_PASSWORD=$dbPassword`r`nCOOKIE_SECURE=false`r`n"
        # CreateNew prevents overwriting a configuration created by another process.
        $stream = [System.IO.File]::Open($envPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write)
        try {
            $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($content)
            $stream.Write($bytes, 0, $bytes.Length)
        } finally { $stream.Dispose() }
        Write-Host 'Created .env with a random database password. Keep this file for future starts.'
    } else {
        # Existing credentials must never be regenerated: PostgreSQL retains its original password.
        $existing = [System.IO.File]::ReadAllText($envPath)
        if ($existing -match '(?m)^\s*POSTGRES_PASSWORD\s*=\s*replace-with-a-long-random-alphanumeric-password\s*$') {
            throw 'Edit POSTGRES_PASSWORD in .env before starting. Use a password made of letters and digits.'
        }
    }

    & docker compose config --quiet
    if ($LASTEXITCODE -ne 0) { throw 'Invalid configuration. Check POSTGRES_PASSWORD in .env; keep existing database credentials.' }
    & docker compose up -d --build
    if ($LASTEXITCODE -ne 0) { throw 'Deployment failed. Review the Docker error above.' }
    $address = & docker compose port web 3001
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read the web port. Run: docker compose ps' }
    $appPort = (($address | Select-Object -First 1) -split ':')[-1]
    Write-Host "QuizKit: http://localhost:$appPort"
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    Pop-Location
}
