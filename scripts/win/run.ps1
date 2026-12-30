# Ejecuta pasos de validacion (npm) sobre el codigo subido por scripts/win/sync.sh.
# Vive en C:\onyx\run.ps1 (copia de este archivo). Solo trabaja bajo C:\onyx\.
# Uso: powershell -NoProfile -ExecutionPolicy Bypass -File C:\onyx\run.ps1 -Branch rama -Steps ci,typecheck,unit,build
param(
  [string]$Branch = 'default',
  [string]$Steps = 'ci,typecheck,unit,build',
  [string]$Root = 'C:\onyx',
  [string]$Spec = '',
  [string]$BatchId = '',
  [string]$ArchiveSha256 = '',
  [string]$ReleaseHead = '',
  [string]$ReleaseVersion = ''
)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$Branch = $Branch -replace '[\\/:*?"<>|]', '-'
$batch = $BatchId -or $ArchiveSha256
$release = $ReleaseHead -or $ReleaseVersion
if ($batch -and ($Root -ne 'C:\onyx' -or $BatchId -cnotmatch '^[a-f0-9]{32}$' -or $ArchiveSha256 -cnotmatch '^[a-f0-9]{64}$')) {
  Write-Error 'Lote incompleto o raíz distinta de C:\onyx.'
  exit 2
}
if ($release -and (-not $batch -or $Branch -cne 'main' -or $Steps -cne 'ci,package' -or $Spec -or
    $ReleaseHead -cnotmatch '^[a-f0-9]{40}$' -or $ReleaseVersion -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+$')) {
  Write-Error 'Datos de entrega incorrectos.'
  exit 2
}
$inbox = Join-Path $Root 'inbox\lazunox.tgz'
$stage = Join-Path $Root 'stage'
$wt = Join-Path $Root 'wt'
$logs = Join-Path $Root "logs\$Branch"
$summary = Join-Path $logs 'summary.txt'
$limits = @{ ci = 900; typecheck = 300; unit = 600; build = 300; e2e = 2400; package = 1500; lint = 300; format = 300; noop = 60; fetch = 600; bundle = 60; python = 900; ripgrep = 300; parity = 300 }
$cmds = @{ ci = 'npm ci'; typecheck = 'npm run typecheck'; unit = 'npm test'; build = 'npm run build'; e2e = 'npm run test:e2e'; package = 'node scripts\fetch-ripgrep.mjs --if-missing && node scripts\fetch-python.mjs --if-missing && npm run package:win'; lint = 'npm run lint'; format = 'npm run format:check'; noop = 'node -v'; fetch = 'node scripts\fetch-opencode.mjs'; bundle = 'node scripts\check-win-bundle.mjs'; python = 'node scripts\fetch-python.mjs --if-missing'; ripgrep = 'node scripts\fetch-ripgrep.mjs --if-missing'; parity = 'node scripts\win\parity-check.mjs' }

New-Item -ItemType Directory -Force $logs, $stage, $wt, (Join-Path $Root 'npm-cache') | Out-Null
Set-Content -Path $summary -Value ("RUN " + (Get-Date -Format s) + " branch=$Branch steps=$Steps") -Encoding ascii

function Log([string]$m) { Add-Content -Path $summary -Value $m -Encoding ascii; Write-Output $m }

function Stop-Orphans {
  $self = $PID
  $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue
  foreach ($p in $procs) {
    if ($p.ProcessId -eq $self) { continue }
    $exe = [string]$p.ExecutablePath
    $cl = [string]$p.CommandLine
    $hit = $false
    if ($exe -and $exe.StartsWith("$Root\wt\", [StringComparison]::OrdinalIgnoreCase)) { $hit = $true }
    elseif ($cl -match 'lazunox-e2e-|lazunox-smoke-') { $hit = $true }
    elseif ($exe -and $exe.StartsWith("$Root\", [StringComparison]::OrdinalIgnoreCase) -and $cl -match 'opencode(\.exe)?"?\s+serve') { $hit = $true }
    elseif ($cl -match [regex]::Escape("$Root\wt\") -and $p.Name -match '^(node|cmd|electron)\.exe$') { $hit = $true }
    if ($hit) {
      & taskkill.exe /PID $p.ProcessId /T /F *> $null
      Log ("orphan killed: pid=" + $p.ProcessId + " " + $p.Name)
    }
  }
}

function Finish([int]$code) {
  Stop-Orphans
  if ($archiveLock) { $archiveLock.Dispose() }
  Log "EXIT=$code"
  exit $code
}

$env:Path = "$Root\node22;$env:Path"
$env:npm_config_cache = Join-Path $Root 'npm-cache'
$env:npm_config_update_notifier = 'false'
$env:npm_config_fund = 'false'
$env:npm_config_audit = 'false'
$env:CI = '1'

$archiveLock = $null
if ($batch) {
  try {
    # Mantiene el mismo archivo durante la extracción y la ejecución. No admite un inbox anterior o ausente.
    $archiveLock = [IO.File]::Open($inbox, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    $actual = (Get-FileHash -LiteralPath $inbox -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    if ($actual -cne $ArchiveSha256) { throw 'Archivo distinto del lote.' }
  } catch {
    if ($archiveLock) { $archiveLock.Dispose() }
    Log 'sync: FAIL (no se pudo validar el archivo de este lote)'
    exit 2
  }
  Log "BATCH=$BatchId SHA256=$ArchiveSha256"
}
Stop-Orphans

if (Test-Path $inbox) {
  if (Test-Path $stage) { Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue }
  if ($batch -and (Test-Path $stage)) { Log 'sync: FAIL (stage anterior)'; Finish 2 }
  New-Item -ItemType Directory -Force $stage | Out-Null
  & "$env:SystemRoot\System32\tar.exe" -xzf $inbox -C $stage
  if ($LASTEXITCODE -ne 0) { Log "extract: FAIL ($LASTEXITCODE)"; Finish 2 }
  # Para una entrega se copian incluso los archivos que comparten tamaño y hora con otro commit.
  $extraCopy = @()
  if ($release) { $extraCopy = @('/IS', '/IT') }
  & robocopy.exe $stage $wt /MIR @extraCopy /XD node_modules out dist (Join-Path $wt 'resources\opencode-bin\bin') (Join-Path $wt 'resources\wsl-images') (Join-Path $wt 'resources\computer-use\win\bin') (Join-Path $wt 'resources\python-bin') (Join-Path $wt 'resources\ripgrep-bin\bin') /XF .lockhash /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { Log "robocopy: FAIL ($LASTEXITCODE)"; Finish 2 }
  Log 'sync: ok'
} else {
  if ($batch) { Log 'sync: FAIL (sin archivo de lote)'; Finish 2 }
  Log 'sync: sin inbox, se usa wt tal cual'
}

Set-Location $wt -ErrorAction Stop
if ($release) {
  $meta = Get-Content -LiteralPath (Join-Path $wt 'package.json') -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
  if ($meta.version -cne $ReleaseVersion) { Log 'sync: FAIL (versión de entrega)'; Finish 2 }
}
$allOk = $true
foreach ($raw in ($Steps -split '[,; ]+')) {
  $s = $raw.Trim()
  if (-not $s) { continue }
  if (-not $cmds.ContainsKey($s)) { Log "${s}: FAIL (paso desconocido)"; $allOk = $false; break }
  $cmd = $cmds[$s]
  if ($s -eq 'e2e' -and $Spec) { $cmd = "npm run test:e2e -- $Spec" }
  if ($s -eq 'ci') {
    $hash = (Get-FileHash -Algorithm SHA256 (Join-Path $wt 'package-lock.json')).Hash
    $hf = Join-Path $wt 'node_modules\.lockhash'
    if ((Test-Path $hf) -and ((Get-Content $hf -Raw).Trim() -eq $hash)) { Log 'ci: SKIP (package-lock sin cambios)'; continue }
  }
  $log = Join-Path $logs "$s.log"
  $limit = [int]$limits[$s]
  $t0 = Get-Date
  if ($release -and $s -eq 'package') { $packageStart = [DateTime]::UtcNow }
  $p = Start-Process -FilePath cmd.exe -ArgumentList "/d /c $cmd > `"$log`" 2>&1" -WorkingDirectory $wt -PassThru -WindowStyle Hidden
  $done = $p.WaitForExit($limit * 1000)
  if (-not $done) {
    & taskkill.exe /PID $p.Id /T /F *> $null
    Stop-Orphans
    $secs = [int]((Get-Date) - $t0).TotalSeconds
    Log "${s}: FAIL (limite de $limit s superado, ${secs}s)"
    $allOk = $false
    break
  }
  $rc = $p.ExitCode
  $secs = [int]((Get-Date) - $t0).TotalSeconds
  if ($rc -eq 0) {
    if ($s -eq 'ci') { New-Item -ItemType Directory -Force (Join-Path $wt 'node_modules') | Out-Null; Set-Content -Path (Join-Path $wt 'node_modules\.lockhash') -Value $hash -Encoding ascii }
    Log "${s}: PASS (${secs}s)"
  } else {
    Log "${s}: FAIL (codigo $rc, ${secs}s) log=$log"
    $allOk = $false
    break
  }
}
if ($allOk -and $release) {
  try {
    $installer = Get-Item -LiteralPath (Join-Path $wt "dist\Lazunox-Setup-$ReleaseVersion-x64.exe") -ErrorAction Stop
    $asar = Get-Item -LiteralPath (Join-Path $wt 'dist\win-unpacked\resources\app.asar') -ErrorAction Stop
    foreach ($item in @($installer, $asar)) {
      if ($item.PSIsContainer -or $item.Length -le 0 -or $item.LastWriteTimeUtc -lt $packageStart -or
          ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Salida ausente, antigua o enlazada.' }
    }
    $installerSha = (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    $asarSha = (Get-FileHash -LiteralPath $asar.FullName -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    Log "RECEIPT=$BatchId $ReleaseHead $installerSha $asarSha"
  } catch {
    Log 'package: FAIL (no se pudo comprobar la salida de este lote)'
    Finish 2
  }
}
if ($allOk) { Finish 0 } else { Finish 1 }
