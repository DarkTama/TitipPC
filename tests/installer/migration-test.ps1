<#
Moves a real 2.1.0 install to TitipPC on a throwaway GitHub machine: the cases of "How it is tested" in
docs/superpowers/plans/2026-12-22-titippc-rebrand.md. It installs, stops and deletes services and folders, so it
refuses to run anywhere but in GitHub Actions.
#>
param(
    [Parameter(Mandatory)][string]$NewSetup,
    [Parameter(Mandatory)][string]$OldSetup,
    [string]$Work = (Join-Path ([IO.Path]::GetTempPath()) 'migration-test')
)

if ($env:GITHUB_ACTIONS -ne 'true') {
    Write-Error 'This test installs and removes services. It only runs in GitHub Actions.'
    exit 2
}

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security, System.Drawing

$NewSetup = (Resolve-Path $NewSetup).Path
$OldSetup = (Resolve-Path $OldSetup).Path
$logs = Join-Path $Work 'logs'
New-Item -ItemType Directory -Force $logs | Out-Null

$oldDir = 'C:\Custom PC'          # 2.x need not be in the default folder
$oldData = 'C:\ProgramData\ParentalControl'
$newDir = 'C:\Program Files\TitipPC'
$newData = 'C:\ProgramData\TitipPC'
$setupLogs = 'C:\Windows\Logs\TitipPC'
$run = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'
$uninstall = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$oldKey = "$uninstall\{A1B2C3D4-E5F6-7890-ABCD-EF1234567890}_is1"
$newKey = "$uninstall\{1C83F873-B807-47C3-B6C9-BE1919CA5792}_is1"
$oldShortcuts = @(
    (Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) 'Parental Control.lnk'),
    (Join-Path ([Environment]::GetFolderPath('CommonPrograms')) 'Parental Control'))
$newShortcuts = @(
    (Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) 'TitipPC.lnk'),
    (Join-Path ([Environment]::GetFolderPath('CommonPrograms')) 'TitipPC\TitipPC.lnk'))
$silent = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART')
$secret = 'ci-vps-secret'

function Step($text) { Write-Host "`n=== $text ===" }
function Check([bool]$condition, $what) {
    if (-not $condition) { throw "CHECK FAILED: $what" }
    Write-Host "  ok: $what"
}

function Wait-Until([scriptblock]$condition, $what, [int]$seconds = 90) {
    $until = (Get-Date).AddSeconds($seconds)
    while (-not (& $condition)) {
        if ((Get-Date) -gt $until) { throw "TIMEOUT: $what" }
        Start-Sleep -Milliseconds 500
    }
}

function Service($name) { Get-CimInstance Win32_Service -Filter "Name='$name'" }
function Running($name) { $s = Service $name; $null -ne $s -and $s.State -eq 'Running' }
function Answers($path) {
    try { (Invoke-WebRequest "http://127.0.0.1:5050$path" -TimeoutSec 3 -UseBasicParsing).StatusCode -eq 200 } catch { $false }
}

function Run-Setup($exe, $name, [string[]]$extra = @()) {
    $log = Join-Path $logs "$name.log"
    $process = Start-Process $exe -ArgumentList ($silent + $extra + "/LOG=$log") -PassThru
    if (-not $process.WaitForExit(600000)) { $process.Kill(); throw "$name did not finish in 10 minutes" }
    Write-Host "  $name exit code $($process.ExitCode)"
    return $process.ExitCode
}

# Seeds and reads the database. "fingerprint" prints the seeded rows, without the capture folder.
$python = Join-Path $Work 'db.py'
@'
import json, sqlite3, sys, datetime, ntpath
mode, database = sys.argv[1], sys.argv[2]
c = sqlite3.connect(database, timeout=30)
now = datetime.datetime.now()
day = lambda n: (now + datetime.timedelta(days=n)).strftime('%Y-%m-%d')
if mode == 'seed':
    blob, captures = sys.argv[3], json.loads(open(sys.argv[4], encoding='utf-8-sig').read())
    for n, name in ((1, 'CiAnak'), (2, 'CiAdik')):
        uid = c.execute('insert into users (sid, username, is_restricted) values (?,?,1)', ('S-1-5-21-777-%d' % n, name)).lastrowid
        for d in range(7):
            c.execute('insert into schedule_days (user_id, day_of_week, daily_minutes, schedule_start, schedule_end) values (?,?,?,?,?)', (uid, d, 60 + d, '07:00', '21:00'))
        c.execute('insert into schedule_exceptions (user_id, exception_date, daily_minutes, schedule_start, schedule_end, created_at) values (?,?,?,?,?,?)', (uid, day(5), 200, '08:00', '22:00', now.isoformat()))
        for d in range(3):
            c.execute('insert into usage (user_id, date, minutes_used, bonus_minutes) values (?,?,?,?)', (uid, day(-d - 1), 30 + d, d))
        for d in range(12):
            c.execute('insert into events (timestamp, user_sid, event_type, details) values (?,?,?,?)', ((now - datetime.timedelta(hours=d)).strftime('%Y-%m-%dT%H:%M:%S.000'), 'S-1-5-21-777-%d' % n, 'LOGIN', 'seed-%d-%d' % (n, d)))
    uid = c.execute("select id from users where username='CiAnak'").fetchone()[0]
    for path, size in captures:
        c.execute('insert into screen_captures (user_id, timestamp, file_path, width, height, file_size_bytes, trigger_type) values (?,?,?,?,?,?,?)', (uid, now.isoformat(), path, 32, 24, size, 'MANUAL'))
    c.execute("insert or replace into app_settings (key, value) values ('vps_secret', ?)", (blob,))
    c.commit()
elif mode == 'fingerprint':
    q = lambda sql: c.execute(sql).fetchall()
    ids = "(select id from users where sid like 'S-1-5-21-777-%')"
    print(json.dumps({
        'users': q("select id, sid, username, is_restricted from users where sid like 'S-1-5-21-777-%' order by id"),
        'schedule': q('select user_id, day_of_week, daily_minutes, schedule_start, schedule_end from schedule_days where user_id in %s order by 1,2' % ids),
        'exceptions': q('select user_id, exception_date, daily_minutes from schedule_exceptions where user_id in %s order by 1,2' % ids),
        'usage': q('select user_id, date, minutes_used, bonus_minutes from usage where user_id in %s order by 1,2' % ids),
        'events': q("select timestamp, user_sid, details from events where details like 'seed-%' order by details"),
        'captures': [(ntpath.basename(p), s) for p, s in q('select file_path, file_size_bytes from screen_captures order by file_path')],
    }))
elif mode == 'paths':
    print('\n'.join(r[0] for r in c.execute('select file_path from screen_captures order by file_path')))
elif mode == 'secret':
    print(c.execute("select value from app_settings where key='vps_secret'").fetchone()[0])
elif mode == 'mark':
    c.execute("insert or replace into app_settings (key, value) values ('ci_after_move', 'kept')")
    c.commit()
elif mode == 'marked':
    print(c.execute("select count(*) from app_settings where key='ci_after_move'").fetchone()[0])
c.close()
'@ | Set-Content $python -Encoding utf8

function Db($mode, $data, [string[]]$more = @()) {
    $out = & python -I $python $mode (Join-Path $data 'data.db') @more
    if ($LASTEXITCODE -ne 0) { throw "db.py $mode failed" }
    return ($out -join "`n")
}

# Holds something the upgrade needs until the installer says it is rolling back (the old service needs it again).
$blocker = Join-Path $Work 'blocker.ps1'
@'
param($What, $SetupLog, $Ready)
$until = (Get-Date).AddMinutes(8)
if ($What -eq 'database') {
    # A locked byte at the start of the database: reading it for a copy fails.
    $file = [IO.File]::Open('C:\ProgramData\ParentalControl\data.db', 'Open', 'ReadWrite', 'ReadWrite')
    $file.Lock(0, 1)
    Set-Content $Ready 'held'
} else {
    Set-Content $Ready 'waiting for the port'
    while ($true) {
        try {
            $listener = [Net.Sockets.TcpListener]::Create(5050)
            $listener.ExclusiveAddressUse = $true
            $listener.Start()
            break
        } catch { if ((Get-Date) -gt $until) { exit 1 }; Start-Sleep -Milliseconds 100 }
    }
}
while ((Get-Date) -lt $until) {
    if ((Test-Path $SetupLog) -and (Get-Content $SetupLog -Raw) -match 'r8: rolling back') { break }
    Start-Sleep -Milliseconds 100
}
'@ | Set-Content $blocker -Encoding utf8

function Check-OldInstallWorks($fingerprint) {
    Wait-Until { Running 'ParentalControl.Service' } 'the old service runs again'
    Wait-Until { Answers '/request' } 'the old dashboard answers'
    Check ((Service 'ParentalControl.Service').StartMode -eq 'Auto') 'the old service is still automatic'
    Check ((Service 'ParentalControl.Service').PathName -like "*$oldDir*") 'it runs from its old folder'
    Check ((Db 'fingerprint' $oldData) -eq $fingerprint) 'the old data is all there'
    Check ($null -ne (Get-ItemProperty $run).PSObject.Properties['ParentalControlAgent']) 'the old Run value is there'
    Check (Test-Path $oldKey) 'the old uninstall entry is there'
}

function Check-NothingNew {
    Check ($null -eq (Service 'TitipPC.Service')) 'no new service'
    Check (-not (Test-Path $newData)) 'no new data folder'
    Check (-not (Test-Path "$newData.partial")) 'no partial copy'
    Check (-not (Test-Path "$newDir\service")) 'no new program files'
    Check (-not (Test-Path $newKey)) 'no new uninstall entry'
    Check ($null -eq (Get-ItemProperty $run).PSObject.Properties['TitipPCAgent']) 'no new Run value'
    Check (-not (Get-NetFirewallRule -DisplayName 'TitipPC Web' -ErrorAction SilentlyContinue)) 'no new firewall rule'
    foreach ($item in $newShortcuts) { Check (-not (Test-Path $item)) "no shortcut $item" }
}

function Check-NoOldPieces {
    Check ($null -eq (Service 'ParentalControl.Service')) 'the old service is gone'
    Check ($null -eq (Get-ItemProperty $run).PSObject.Properties['ParentalControlAgent']) 'the old Run value is gone'
    Check (-not (Get-NetFirewallRule -DisplayName 'Parental Control Web' -ErrorAction SilentlyContinue)) 'the old firewall rule is gone'
    foreach ($item in $oldShortcuts) { Check (-not (Test-Path $item)) "no shortcut $item" }
    Check (-not (Test-Path $oldKey)) 'the old uninstall entry is gone'
    Check (-not (Test-Path $oldDir)) 'the old program folder is gone'
}

# Who owns what SYSTEM and the elevated installer make: the migration trusts an existing folder only by this.
function Check-Owner($folder) {
    $owner = (Get-Acl $folder).GetOwner([Security.Principal.SecurityIdentifier]).Value
    Check ($owner -in 'S-1-5-18', 'S-1-5-32-544') "$folder is owned by SYSTEM or Administrators ($owner)"
}

# What a standard user can do before the upgrade: make the data folder, with a database of their own.
function Plant-DataFolder {
    New-Item -ItemType Directory -Force $newData | Out-Null
    Set-Content "$newData\data.db" 'planted'
    & icacls $newData /setowner $child /T | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'could not give the planted folder to the child' }
}

function Check-PlantedSetAside {
    $aside = @(Get-ChildItem 'C:\ProgramData' -Directory -Filter 'TitipPC.aside-*')
    Check ($aside.Count -eq 1 -and (Get-Content "$($aside[0].FullName)\data.db") -eq 'planted') 'the planted folder was set aside'
    Remove-Item $aside[0].FullName -Recurse -Force
}

function Check-NewInstall {
    $service = Service 'TitipPC.Service'
    Check ($null -ne $service) 'TitipPC.Service exists'
    Check ($service.State -eq 'Running') 'it runs'
    Check ($service.StartMode -eq 'Auto') 'it is automatic'
    Check ($service.PathName -like "*$newDir\service\TitipPC.Service.exe*") 'from the new folder'
    $health = Invoke-RestMethod 'http://127.0.0.1:5050/api/health' -TimeoutSec 10
    Check ($health.app -eq 'TitipPC' -and $health.version -like '3.*') "health answers with version $($health.version)"
    Check (Test-Path $newKey) 'the new uninstall entry is there'
    foreach ($item in $newShortcuts) { Check (Test-Path $item) "shortcut $item" }
    Check ((Get-ItemProperty $run).TitipPCAgent -like "*$newDir*") 'the new Run value'
    Check ($null -ne (Get-NetFirewallRule -DisplayName 'TitipPC Web' -ErrorAction SilentlyContinue)) 'the new firewall rule'
    Check-Owner $newData
    $acl = Get-Acl $newData
    $who = @($acl.Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } | Sort-Object -Unique)
    Check ($acl.AreAccessRulesProtected -and ($who -join ',') -eq 'S-1-5-18,S-1-5-32-544') "data folder for SYSTEM and Administrators only ($($who -join ','))"
}

function Copy-Logs {
    foreach ($folder in $setupLogs, "$oldData\logs", "$newData\logs") {
        if (Test-Path $folder) { Copy-Item $folder (Join-Path $logs ($folder -replace '[:\\ ]+', '_')) -Recurse -Force -ErrorAction SilentlyContinue }
    }
    Get-Service *ParentalControl*, *TitipPC* -ErrorAction SilentlyContinue | Format-Table | Out-String | Set-Content (Join-Path $logs 'services.txt')
}

$started = @()
$child = 'ciChild'
try {
    New-LocalUser $child -Password (ConvertTo-SecureString "Ci-$([guid]::NewGuid())" -AsPlainText -Force) | Out-Null

    Step 'Install the published 2.1.0 in a folder of its own'
    Check ((Run-Setup $OldSetup 'old-install' @("/DIR=`"$oldDir`"")) -eq 0) 'installed'
    Wait-Until { Running 'ParentalControl.Service' } 'the old service runs'
    Wait-Until { Answers '/request' } 'the old dashboard answers'

    Step 'Fill it with sample data'
    Stop-Service 'ParentalControl.Service'
    $captureDir = "$oldData\captures\seed"
    New-Item -ItemType Directory -Force $captureDir | Out-Null
    $captures = @()
    $hashes = @{}
    foreach ($n in 1..3) {
        $path = "$captureDir\shot$n.jpg"
        $bitmap = [Drawing.Bitmap]::new(32, 24)
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        $graphics.Clear([Drawing.Color]::FromArgb(40 * $n, 90, 160))
        $graphics.Dispose()
        $bitmap.Save($path, [Drawing.Imaging.ImageFormat]::Jpeg)
        $bitmap.Dispose()
        $captures += , @($path, (Get-Item $path).Length)
        $hashes["shot$n.jpg"] = (Get-FileHash $path).Hash
    }
    $captureList = Join-Path $Work 'captures.json'
    ConvertTo-Json $captures | Set-Content $captureList
    $blob = [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect(
        [Text.Encoding]::UTF8.GetBytes($secret), [Text.Encoding]::UTF8.GetBytes('ParentalControl.Vps.v1'), 'LocalMachine'))
    Db 'seed' $oldData @($blob, $captureList) | Out-Null
    $fingerprint = Db 'fingerprint' $oldData
    Start-Service 'ParentalControl.Service'
    Wait-Until { Answers '/request' } 'the old dashboard answers again'

    foreach ($case in @(
            @{ Name = 'copy-fails'; Holds = 'database'; Reason = 'copying the data failed'; Title = 'The copy fails: the old database is locked' },
            @{ Name = 'no-answer'; Holds = 'port'; Reason = 'the new service did not (answer|start)'; Title = 'The new service does not answer: port 5050 is taken' })) {
        Step $case.Title
        $setupLog = Join-Path $logs "$($case.Name).log"
        $ready = Join-Path $Work "$($case.Name).ready"
        $holder = Start-Process pwsh -ArgumentList '-NoProfile', '-File', "`"$blocker`"", $case.Holds, "`"$setupLog`"", "`"$ready`"" -PassThru -WindowStyle Hidden
        $started += $holder
        Wait-Until { Test-Path $ready } 'the blocker is ready' 30
        $code = Run-Setup $NewSetup $case.Name
        Check ($code -ne 0) "the exit code is not 0 ($code)"
        $text = Get-Content $setupLog -Raw
        Check ($text -match "r8: rolling back: $($case.Reason)") 'rolled back for the expected reason'
        if (-not $holder.WaitForExit(30000)) { $holder.Kill() }
        Check-OldInstallWorks $fingerprint
        Check-NothingNew
    }

    Step 'Run again: the upgrade succeeds, started by the old dashboard as SYSTEM'
    $served = Join-Path $Work 'served'
    New-Item -ItemType Directory -Force $served | Out-Null
    Copy-Item $NewSetup (Join-Path $served 'TitipPCSetup.exe') -Force
    $web = Start-Process python -ArgumentList '-I', '-m', 'http.server', '8765', '--bind', '127.0.0.1', '--directory', "`"$served`"" -PassThru -WindowStyle Hidden
    $started += $web
    Wait-Until { try { (Invoke-WebRequest 'http://127.0.0.1:8765/' -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $false } } 'the download server' 30
    Remove-Item "$setupLogs\setup.log" -Force -ErrorAction SilentlyContinue
    Plant-DataFolder
    try {
        $answer = Invoke-RestMethod 'http://127.0.0.1:5050/api/admin/update/apply' -Method Post -ContentType 'application/json' `
            -Body '{"downloadUrl":"http://127.0.0.1:8765/TitipPCSetup.exe"}' -TimeoutSec 300
        Write-Host "  dashboard: $($answer.success) $($answer.message)"
        Check ([bool]$answer.success) 'the old dashboard started the installer'
    } catch [System.Net.Http.HttpRequestException] {
        Write-Host '  the old service stopped before it answered'
    }
    Wait-Until { (Test-Path "$setupLogs\setup.log") -and -not (Get-Process 'ParentalControlSetup_Update*' -ErrorAction SilentlyContinue) } 'the installer finishes' 420
    Check ((Get-Content "$setupLogs\setup.log" -Raw) -notmatch 'r8: rolling back') 'no rollback'
    Check-NewInstall
    Check-NoOldPieces
    Check-PlantedSetAside
    Check-Owner $setupLogs
    Check ((Get-Content "$newData\migration.json" -Raw | ConvertFrom-Json).state -eq 'complete') 'the marker says complete'
    Check ((Db 'fingerprint' $newData) -eq $fingerprint) 'the seeded rows are the same'
    $paths = @((Db 'paths' $newData) -split "`n" | ForEach-Object Trim)
    Check ($paths.Count -eq 3) 'three captures'
    foreach ($path in $paths) {
        Check ($path.StartsWith("$newData\", [StringComparison]::OrdinalIgnoreCase)) "capture path rewritten: $path"
        $image = [Drawing.Image]::FromFile($path); $width = $image.Width; $image.Dispose()
        Check ($width -eq 32 -and (Get-FileHash $path).Hash -eq $hashes[(Split-Path $path -Leaf)]) 'the capture opens and is the same file'
    }
    $moved = [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect(
        [Convert]::FromBase64String((Db 'secret' $newData).Trim()), [Text.Encoding]::UTF8.GetBytes('TitipPC.Vps.v1'), 'LocalMachine'))
    Check ($moved -eq $secret) 'the VPS secret decrypts'
    Check ((Db 'fingerprint' $oldData) -eq $fingerprint) 'the old data folder is still there as a backup'

    Step '3.0 over 3.0: a normal upgrade'
    Db 'mark' $newData | Out-Null
    $marker = Get-Content "$newData\migration.json" -Raw | ConvertFrom-Json
    Check ((Run-Setup $NewSetup 'upgrade') -eq 0) 'exit code 0'
    Check ((Get-Content (Join-Path $logs 'upgrade.log') -Raw) -notmatch 'migrate-from-2x') 'no migration'
    Wait-Until { Answers '/api/health' } 'the service answers'
    Check-NewInstall
    Check ((Db 'marked' $newData).Trim() -eq '1') 'data written after the move is kept'
    Check ((Db 'fingerprint' $newData) -eq $fingerprint) 'the seeded rows are the same'
    # startDays is meant to change: the service notes the days it started on, for the 30-day clean-up.
    $after = Get-Content "$newData\migration.json" -Raw | ConvertFrom-Json
    foreach ($field in 'source', 'version', 'time', 'state', 'completedAt') { Check ($after.$field -eq $marker.$field) "the marker keeps its $field" }
    Check (@($after.startDays).Count -eq 1) 'the service noted the day it started on'
    Check (-not (Get-ChildItem 'C:\ProgramData' -Directory -Filter 'TitipPC.aside-*')) 'the genuine folder was not set aside'

    Step 'Uninstall: the old backup stays'
    Check ((Run-Setup "$newDir\unins000.exe" 'uninstall') -eq 0) 'exit code 0'
    Wait-Until { -not (Test-Path $newDir) -and -not (Test-Path $newData) } 'TitipPC folders are removed'
    Check ((Db 'fingerprint' $oldData) -eq $fingerprint) 'the old data folder is untouched'

    Step 'A fresh install, then uninstall'
    Remove-Item $oldData -Recurse -Force
    Plant-DataFolder
    Check ((Run-Setup $NewSetup 'fresh') -eq 0) 'exit code 0'
    Wait-Until { Answers '/api/health' } 'the service answers'
    Check-NewInstall
    Check-PlantedSetAside
    Check-NoOldPieces
    Check (-not (Test-Path $oldData)) 'no old data folder was created'
    Check (-not (Test-Path 'C:\Program Files\ParentalControl')) 'no old program folder was created'
    Check (-not (Test-Path "$newData\migration.json")) 'no migration marker'
    # Things next to our folders, old names included, must survive the uninstall.
    $sentinels = "$oldData\sentinel.txt", 'C:\ProgramData\pc-sentinel\a.txt', 'C:\Program Files\pc-sentinel\b.txt'
    foreach ($file in $sentinels) { New-Item -ItemType File -Force $file | Out-Null }
    Check ((Run-Setup "$newDir\unins000.exe" 'fresh-uninstall') -eq 0) 'exit code 0'
    Wait-Until { -not (Test-Path $newDir) -and -not (Test-Path $newData) -and -not (Test-Path $setupLogs) } 'TitipPC folders are removed'
    Check ($null -eq (Service 'TitipPC.Service')) 'the service is gone'
    Check (-not (Get-NetFirewallRule -DisplayName 'TitipPC Web' -ErrorAction SilentlyContinue)) 'the rule is gone'
    foreach ($file in $sentinels) { Check (Test-Path $file) "still there: $file" }
    foreach ($item in $newShortcuts) { Check (-not (Test-Path $item)) "no shortcut $item" }
    Check ($null -eq (Get-ItemProperty $run).PSObject.Properties['TitipPCAgent']) 'the Run value is gone'

    Write-Host "`nALL MIGRATION CASES PASSED"
}
finally {
    Copy-Logs
    foreach ($process in $started) { if (-not $process.HasExited) { $process.Kill() } }
}
