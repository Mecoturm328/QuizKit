# Run on the original Windows Docker host. The source web stays stopped after success.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$ProjectDirectory,
    [string]$ProjectName = ''
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Invoke-Docker {
    param([Parameter(Mandatory=$true)][string[]]$DockerArguments)
    & docker @DockerArguments
    if ($LASTEXITCODE -ne 0) { throw 'Docker 操作失败，请查看上方错误。' }
}
function Invoke-Compose {
    param([Parameter(Mandatory=$true)][string[]]$ComposeCommands)
    $commandArguments = @('compose') + $script:ComposeArguments + $ComposeCommands
    Invoke-Docker -DockerArguments $commandArguments
}
function Write-Utf8([string]$File, [string]$Text) {
    [IO.File]::WriteAllText($File, $Text, [Text.UTF8Encoding]::new($false))
}
function New-MigrationArchive([string]$Directory, [string]$Archive, [object[]]$ExpectedFiles) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::Open($Archive, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($file in $ExpectedFiles) {
            # Older .NET Framework hosts can make CreateFromDirectory use backslashes.
            # Explicit ZIP entry names keep directory structure intact when extracted on Linux.
            $entryName = $file.path.Replace('\', '/')
            $source = Join-Path $Directory $entryName
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $source, $entryName, [IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
    } finally { $zip.Dispose() }
}
function Assert-MigrationArchive([string]$Archive, [object[]]$ExpectedFiles) {
    $remaining = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
    foreach ($file in $ExpectedFiles) { $remaining.Add($file.path.Replace('\', '/'), $file) }
    $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        if ($zip.Entries.Count -ne $remaining.Count) {
            throw "迁移压缩包文件数量不符：预期 $($remaining.Count)，实际 $($zip.Entries.Count)。"
        }
        foreach ($entry in $zip.Entries) {
            if ($entry.FullName.Contains('\') -or !$remaining.ContainsKey($entry.FullName)) {
                throw "迁移压缩包包含非标准路径、重复或未知文件：$($entry.FullName)"
            }
            $file = $remaining[$entry.FullName]
            if ($entry.Length -ne $file.bytes) { throw "迁移压缩包文件大小不符：$($entry.FullName)" }
            $stream = $entry.Open()
            try {
                $hasher = [Security.Cryptography.SHA256]::Create()
                try { $hash = [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
                finally { $hasher.Dispose() }
            } finally { $stream.Dispose() }
            if ($hash -ne $file.sha256) { throw "迁移压缩包文件校验失败：$($entry.FullName)" }
            $remaining.Remove($entry.FullName) | Out-Null
        }
        if ($remaining.Count -ne 0) { throw "迁移压缩包缺少文件：$($remaining.Keys -join '、')" }
    } finally { $zip.Dispose() }
}
function Protect-Directory([string]$Directory) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in @($identity, [Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
        $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $Directory -AclObject $acl
}

$root = (Resolve-Path -LiteralPath $ProjectDirectory).Path
if (!(Test-Path -LiteralPath (Join-Path $root 'compose.yaml')) -or !(Test-Path -LiteralPath (Join-Path $root '.env'))) {
    throw '请指定原来正在使用的 QuizKit 项目目录，必须保留原 compose.yaml 和 .env。'
}
$countsSql = Join-Path $PSScriptRoot 'counts.sql'
if (!(Test-Path -LiteralPath $countsSql)) { throw '请保留导出脚本旁的 counts.sql。' }
if ($ProjectName -and $ProjectName -notmatch '^[a-z0-9][a-z0-9_-]*$') { throw 'Compose 项目名格式不正确。' }
$script:ComposeArguments = @()
if ($ProjectName) { $script:ComposeArguments += @('-p', $ProjectName) }
$backupComplete = $false
$resumeOnFailure = $false
$db = ''
$tempDump = ''
$tempSql = ''
Push-Location -LiteralPath $root
try {
    Invoke-Docker -DockerArguments @('compose', 'version') | Out-Null
    Invoke-Docker -DockerArguments @('info', '--format', '{{.OSType}}') | Out-Null
    Invoke-Compose -ComposeCommands @('config', '--quiet') | Out-Null
    $web = (Invoke-Compose -ComposeCommands @('ps', '-q', 'web') | Out-String).Trim()
    $db = (Invoke-Compose -ComposeCommands @('ps', '-q', 'db') | Out-String).Trim()
    if ($web -notmatch '^[a-f0-9]{12,64}$' -or $db -notmatch '^[a-f0-9]{12,64}$') {
        throw '没有找到唯一、运行中的原 web/db。请核对原目录和原 Compose 项目名，不能用新空项目导出。'
    }
    $dbUser = (Invoke-Docker -DockerArguments @('exec', $db, 'printenv', 'POSTGRES_USER') | Out-String).Trim()
    $dbName = (Invoke-Docker -DockerArguments @('exec', $db, 'printenv', 'POSTGRES_DB') | Out-String).Trim()
    if (!$dbUser -or !$dbName) { throw '原数据库参数不完整。' }
    # This probe prints only the data directory. Never print environment values or keys.
    $probeCode = @'
const fs=require('node:fs'),path=require('node:path');
const u=new URL(process.env.DATABASE_URL);
if(u.hostname!=='db'||decodeURIComponent(u.pathname.slice(1))!==process.argv[1]||decodeURIComponent(u.username)!==process.argv[2])throw Error('应用没有连接此 Compose db 服务，请按实际数据库另行导出');
const dataDir=path.resolve(process.env.DATA_DIR||'.data');
if(fs.readFileSync(path.join(dataDir,'master.key')).length!==32)throw Error('原 AI 加密主密钥异常');
console.log(JSON.stringify({dataDir}));
'@
    $probe = (Invoke-Docker -DockerArguments @('exec', $web, 'node', '-e', $probeCode, $dbName, $dbUser) | Out-String).Trim() | ConvertFrom-Json
    $version = (Invoke-Docker -DockerArguments @('exec', $db, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', $dbUser, '-d', $dbName, '-c', 'SHOW server_version_num;') | Out-String).Trim()
    $major = [int][Math]::Floor(([int]$version) / 10000)
    if ($major -gt 18 -or $major -lt 12) { throw '当前迁移包目标为 PostgreSQL 18，不支持此源版本。' }
    $stamp = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0,8)
    $bundle = Join-Path $root ('backups\aws-migration-' + $stamp)
    New-Item -ItemType Directory -Path $bundle -Force | Out-Null
    Protect-Directory $bundle
    $dataRoot = Join-Path $bundle 'data'
    $appData = Join-Path $dataRoot 'app-data'
    $config = Join-Path $dataRoot 'source-config'
    New-Item -ItemType Directory -Path $appData,$config -Force | Out-Null
    foreach ($file in @('.env','compose.yaml','compose.override.yaml','compose.override.yml')) {
        $source = Join-Path $root $file
        if (Test-Path -LiteralPath $source) { Copy-Item -LiteralPath $source -Destination (Join-Path $config $file) }
    }
    $tempDump = '/tmp/quizkit-migration-' + $stamp + '.dump'
    $tempSql = '/tmp/quizkit-migration-' + $stamp + '.sql'
    Write-Host '正在停止原网站并等待进行中的作答完成，数据库保持运行。'
    $resumeOnFailure = $true
    Invoke-Compose -ComposeCommands @('stop', '-t', '120', 'web') | Out-Null
    Invoke-Docker -DockerArguments @('cp', $countsSql, "${db}:$tempSql") | Out-Null
    $countsText = (Invoke-Docker -DockerArguments @('exec', $db, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', $dbUser, '-d', $dbName, '-f', $tempSql) | Out-String).Trim()
    $counts = $countsText | ConvertFrom-Json
    foreach ($table in @('users','sessions','banks','questions','progress','attempts','ai_configs')) {
        if ($counts.PSObject.Properties.Name -notcontains $table) { throw "原数据库缺少 $table，停止导出。" }
    }
    Write-Host '正在导出完整数据库和应用数据目录。'
    # Binary dump stays inside the container until docker cp; no PowerShell binary redirection.
    Invoke-Docker -DockerArguments @('exec', $db, 'pg_dump', '-U', $dbUser, '-d', $dbName, '-Fc', '-f', $tempDump) | Out-Null
    Invoke-Docker -DockerArguments @('exec', $db, 'chmod', '600', $tempDump) | Out-Null
    Invoke-Docker -DockerArguments @('exec', $db, 'pg_restore', '--list', $tempDump) | Out-Null
    Invoke-Docker -DockerArguments @('cp', "${db}:$tempDump", (Join-Path $dataRoot 'database.dump')) | Out-Null
    Invoke-Docker -DockerArguments @('cp', "${web}:$($probe.dataDir)/.", $appData) | Out-Null
    if ((Get-Item -LiteralPath (Join-Path $appData 'master.key')).Length -ne 32) { throw '主密钥备份长度异常。' }
    $allEntries = @(Get-ChildItem -LiteralPath $dataRoot -Recurse -Force)
    if ($allEntries | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }) { throw '应用数据包含链接，需单独核对后迁移。' }
    $files = @($allEntries | Where-Object { !$_.PSIsContainer } | Sort-Object FullName | ForEach-Object {
        [ordered]@{ path=$_.FullName.Substring($dataRoot.Length+1).Replace('\','/'); bytes=$_.Length; sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
    })
    $manifest = [ordered]@{ format='quizkit-migration-v1'; createdAt=[DateTime]::UtcNow.ToString('o'); postgresMajor=$major; counts=$counts; files=$files }
    $manifestPath = Join-Path $dataRoot 'manifest.json'
    Write-Utf8 $manifestPath (($manifest | ConvertTo-Json -Depth 12) + "`n")
    Write-Utf8 (Join-Path $dataRoot 'manifest.sha256') ((Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant() + "  manifest.json`n")
    $archiveFiles = @($files) + @(foreach ($name in @('manifest.json', 'manifest.sha256')) {
        $file = Get-Item -LiteralPath (Join-Path $dataRoot $name)
        [ordered]@{ path=$name; bytes=$file.Length; sha256=(Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
    })
    $archive = Join-Path $bundle ('QuizKit-data-' + $stamp + '.zip')
    New-MigrationArchive -Directory $dataRoot -Archive $archive -ExpectedFiles $archiveFiles
    Write-Host '正在校验压缩包内每个文件的路径、大小和 SHA-256。'
    Assert-MigrationArchive -Archive $archive -ExpectedFiles $archiveFiles
    $backupComplete = $true
    Write-Host "导出完成：$archive"
    Write-Host "账号 $($counts.users)；题库 $($counts.banks)；题目 $($counts.questions)；答题记录 $($counts.attempts)。"
    Write-Host '原网站保持停止，避免导出后继续答题产生漏迁数据；原数据库、数据卷和文件全部保留。'
    Write-Host '把此数据包和工具包中的 aws/QuizKit 程序目录上传到自己的 AWS，按指南恢复。'
} finally {
    if ($db -and $tempDump) { & docker exec $db rm -f $tempDump $tempSql | Out-Null }
    if ($resumeOnFailure -and !$backupComplete) {
        Write-Warning '导出没有完成，正在恢复原网站运行。不要使用未完成的数据包。'
        & docker compose @script:ComposeArguments start web
    }
    Pop-Location
}
