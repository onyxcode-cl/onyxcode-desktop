# Verificacion SIN firma del paquete de Windows (tanda 4). Solo trabaja bajo C:\onyx\ y deja todo limpio.
# Uso: powershell -NoProfile -ExecutionPolicy Bypass -File C:\onyx\wt\scripts\win\pack-check.ps1 [-Branch rama] [-Install]
# Comprueba: artefacto y tamano, asar sin codigo de macOS, node-pty desempaquetado, fuses, opencode.exe --version, metadatos PE,
# humo de la app EMPAQUETADA (proceso vivo, opencode.exe hijo < 30 s, terminal PowerShell por CDP, sin huerfanos al cerrar) y,
# con -Install, instalacion silenciosa en C:\onyx\inst, arranque, desinstalacion silenciosa y limpieza. La desinstalacion silenciosa (/S)
# no pregunta por la distro Lazunox-Tareas (respuesta NO): se comprueba que la lista de distros de WSL no cambia; esta prueba NO crea distros.
# -Wt: carpeta del repo (por defecto $Root\wt; en CI es el workspace). -NoSmoke: solo comprobaciones estaticas (sin arrancar la app ni instalar).
# En CI (windows.yml) $Root es una carpeta bajo %TEMP% y no existe $Root\node22: se usa el node del PATH.
param([string]$Branch = 'default', [string]$Root = 'C:\onyx', [string]$Wt = '', [switch]$Install, [switch]$NoSmoke, [string]$ReleaseVersion = '')
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$wt = if ($Wt) { $Wt } else { Join-Path $Root 'wt' }
$dist = Join-Path $wt 'dist'
$unp = Join-Path $dist 'win-unpacked'
$exe = Join-Path $unp 'Lazunox.exe'
$logs = Join-Path $Root "logs\$Branch"
New-Item -ItemType Directory -Force $logs | Out-Null
$out = Join-Path $logs 'pack-check.txt'
Set-Content -Path $out -Value ("PACK-CHECK " + (Get-Date -Format s)) -Encoding ascii
function Log([string]$m) { Add-Content -Path $out -Value $m -Encoding ascii; Write-Output $m }
$script:fail = 0
function Check([string]$name, [bool]$ok, [string]$detail = '') {
  if ($ok) { Log "OK    $name $detail" } else { Log "FALLA $name $detail"; $script:fail++ }
}
if (Test-Path "$Root\node22") { $env:Path = "$Root\node22;$env:Path" }
$ud = Join-Path $Root 'tmp\ud'
$inst = Join-Path $Root 'inst'
function LazunoxProcs {
  Get-CimInstance Win32_Process | Where-Object {
    ($_.ExecutablePath -and (($_.ExecutablePath.StartsWith("$Root\", [StringComparison]::OrdinalIgnoreCase)) -or ($_.ExecutablePath.StartsWith("$wt\", [StringComparison]::OrdinalIgnoreCase))) -and $_.Name -match '^(Lazunox|opencode|OpenConsole|conpty)\.exe$') -or
    ($_.CommandLine -and $_.CommandLine -match [regex]::Escape($ud))
  }
}
# Nombres de distros de WSL (solo lectura: `wsl.exe -l -q`; sale en UTF-16LE, se quitan los NUL). Vacio si no hay wsl.exe.
function WslNames {
  try {
    $env:WSL_UTF8 = '1'
    $o = (& wsl.exe -l -q 2>$null | Out-String) -replace [char]0, ''
    return ((($o -split "`r?`n") | ForEach-Object { $_.Trim() } | Where-Object { $_ }) -join ',')
  } catch { return '' }
}
function Cleanup { foreach ($p in (LazunoxProcs)) { & taskkill.exe /PID $p.ProcessId /T /F *> $null } }
function Wait-Gone([int]$sec) { $t0 = Get-Date; while (((Get-Date) - $t0).TotalSeconds -lt $sec) { if (-not (LazunoxProcs)) { return $true }; Start-Sleep -Milliseconds 500 }; return -not (LazunoxProcs) }

Cleanup
Set-Location $wt

# 1. Artefacto
if ($ReleaseVersion) {
  if ($ReleaseVersion -notmatch '^\d+\.\d+\.\d+$') { exit 2 }
  $setup = Get-Item -LiteralPath (Join-Path $dist "Lazunox-Setup-$ReleaseVersion-x64.exe") -ErrorAction Stop
} else {
  $setup = Get-ChildItem $dist -Filter 'Lazunox-Setup-*-x64.exe' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1
}
Check 'instalador existe' ([bool]$setup) ($(if ($setup) { "$($setup.Name) $([math]::Round($setup.Length/1MB,1)) MB" } else { '' }))
if ($setup) { Check 'tamano razonable (50-520 MB; con la imagen de Tareas incluida suma ~135 MB)' ($setup.Length -gt 50MB -and $setup.Length -lt 520MB) }
Check 'win-unpacked existe' (Test-Path $exe)

# 2. asar
$asar = Join-Path $unp 'resources\app.asar'
$list = & npx --no-install @electron/asar list $asar 2>&1 | Out-String
$bad = @('helper.swift', 'launcher', 'updater', 'cu-helper', 'swap.sh') | Where-Object { $list -match [regex]::Escape($_) }
Check 'asar sin helper.swift/launcher/updater' (-not $bad) ("hallazgos: " + ($bad -join ','))
Check 'asar tiene out/main/index.js' ($list -match 'out[\\/]main[\\/]index\.js')
$pty = Join-Path $unp 'resources\app.asar.unpacked\node_modules\node-pty'
$ptyFiles = @()
if (Test-Path $pty) { $ptyFiles = Get-ChildItem $pty -Recurse -File | Where-Object { $_.Name -match '^(conpty\.node|conpty\.dll|OpenConsole\.exe|pty\.node)$' } | ForEach-Object { $_.FullName.Substring($pty.Length) } }
Check 'node-pty desempaquetado (conpty.node, conpty.dll, OpenConsole.exe)' (($ptyFiles | Where-Object { $_ -match 'conpty\.node' }) -and ($ptyFiles | Where-Object { $_ -match 'conpty\.dll' }) -and ($ptyFiles | Where-Object { $_ -match 'OpenConsole\.exe' })) ($ptyFiles -join ' ')

# 3. fuses
$fuses = & npx --no-install @electron/fuses read --app $exe 2>&1 | Out-String
Log ($fuses.Trim())
Check 'fuses: RunAsNode off' ($fuses -match 'RunAsNode\s+is\s+Disabled|RunAsNode\s+is\s+Off|RunAsNode[^\r\n]*Disabled')
Check 'fuses: EmbeddedAsarIntegrityValidation on' ($fuses -match 'EmbeddedAsarIntegrityValidation[^\r\n]*Enabled')
Check 'fuses: OnlyLoadAppFromAsar on' ($fuses -match 'OnlyLoadAppFromAsar[^\r\n]*Enabled')
Check 'fuses: NodeOptions/inspect off' (($fuses -match 'EnableNodeOptionsEnvironmentVariable[^\r\n]*Disabled') -and ($fuses -match 'EnableNodeCliInspectArguments[^\r\n]*Disabled'))

# 4. opencode embebido y metadatos PE
$oc = Join-Path $unp 'resources\opencode\opencode.exe'
$ver = if (Test-Path $oc) { (& $oc --version 2>&1 | Out-String).Trim() } else { '(falta)' }
Check 'opencode.exe --version = 1.19.0' ($ver -eq '1.19.0') $ver
$vi = (Get-Item $exe).VersionInfo
Log ("PE: ProductName=$($vi.ProductName) FileDescription=$($vi.FileDescription) FileVersion=$($vi.FileVersion) ProductVersion=$($vi.ProductVersion) Company=$($vi.CompanyName) Copyright=$($vi.LegalCopyright)")
Check 'PE: ProductName Lazunox' ($vi.ProductName -eq 'Lazunox')
$sig = Get-AuthenticodeSignature $exe
Log ("Firma Authenticode: " + $sig.Status + " (esperado NotSigned: no hay certificado)")

# 5. Humo de la app empaquetada
function Start-Packaged([string]$path, [int]$port) {
  Remove-Item -Recurse -Force $ud -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force $ud -ErrorAction Stop | Out-Null
  # El perfil temporal debe tener ajustes antes de arrancar para evitar migrar datos reales de Lapis u OpenDesk.
  Set-Content -LiteralPath (Join-Path $ud 'settings.json') -Value '{}' -Encoding ascii -ErrorAction Stop
  return Start-Process -FilePath $path -ArgumentList "--user-data-dir=$ud", "--remote-debugging-port=$port" -PassThru -WindowStyle Hidden
}
function Smoke([string]$path, [string]$tag, [int]$port) {
  $t0 = Get-Date
  $p = Start-Packaged $path $port
  $seen = $false
  while (((Get-Date) - $t0).TotalSeconds -lt 30) {
    if ($p.HasExited) { break }
    if (LazunoxProcs | Where-Object { $_.Name -eq 'opencode.exe' }) { $seen = $true; break }
    Start-Sleep -Milliseconds 500
  }
  $secs = [math]::Round(((Get-Date) - $t0).TotalSeconds, 1)
  Check "$tag proceso vivo" (-not $p.HasExited)
  Check "$tag opencode.exe hijo en < 30 s" $seen "(${secs}s)"
  $probe = & node (Join-Path $wt 'scripts\win\pty-probe.mjs') $port $Root close 2>&1 | Out-String
  Log ($probe.Trim())
  Check "$tag terminal PowerShell funcional (conpty, fuse runAsNode off)" ($probe -match '"ok":true')
  # Cierre ordenado (como el usuario) y, si no, por la fuerza; despues no debe quedar nada
  $gone = Wait-Gone 20
  Check "$tag la app sale al cerrar la ventana (decision v1)" $gone
  if (-not $gone) { Log ("quedaban: " + ((LazunoxProcs | ForEach-Object { "$($_.Name)#$($_.ProcessId)" }) -join ' ')); Cleanup }
  Check "$tag sin huerfanos al cerrar" $gone
}
if (-not $NoSmoke) { Smoke $exe 'win-unpacked' 9333 }

# 6. Instalacion silenciosa
if ($Install -and $setup -and -not $NoSmoke) {
  Remove-Item -Recurse -Force $inst -ErrorAction SilentlyContinue
  # Distros de WSL antes de instalar: la desinstalacion silenciosa no debe cambiarlas (esta prueba NO crea distros).
  $wslBefore = WslNames
  $p = Start-Process -FilePath $setup.FullName -ArgumentList '/S', "/D=$inst" -PassThru -WindowStyle Hidden
  Check 'instalacion silenciosa termina (< 120 s)' ($p.WaitForExit(120000)) "codigo=$($p.ExitCode)"
  $ie = Join-Path $inst 'Lazunox.exe'
  Check 'instalado: Lazunox.exe' (Test-Path $ie)
  Check 'instalado: opencode.exe 1.19.0' ((Test-Path (Join-Path $inst 'resources\opencode\opencode.exe')) -and ((& (Join-Path $inst 'resources\opencode\opencode.exe') --version 2>&1 | Out-String).Trim() -eq '1.19.0'))
  $un = Join-Path $inst 'Uninstall Lazunox.exe'
  Check 'instalado: desinstalador' (Test-Path $un)
  $reg = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue | Where-Object { (Get-ItemProperty $_.PSPath).DisplayName -like 'Lazunox*' }
  Check 'registro de desinstalacion (HKCU, por usuario)' ([bool]$reg) (($reg | ForEach-Object { $_.PSChildName }) -join ',')
  if (Test-Path $ie) { Smoke $ie 'instalado' 9334 }
  if (Test-Path $un) {
    $u = Start-Process -FilePath $un -ArgumentList '/S' -PassThru -WindowStyle Hidden
    Check 'desinstalacion silenciosa termina (< 120 s)' ($u.WaitForExit(120000)) "codigo=$($u.ExitCode)"
    # el desinstalador se copia a %TEMP% y se relanza: esperar a que desaparezca la carpeta
    $t0 = Get-Date; while ((Test-Path $inst) -and (((Get-Date) - $t0).TotalSeconds -lt 60)) { Start-Sleep -Seconds 1 }
  }
  $left = if (Test-Path $inst) { (Get-ChildItem $inst -Recurse -Force | Measure-Object).Count } else { 0 }
  # Sin distro Lazunox-Tareas y en silencioso (/S) el desinstalador no pregunta ni toca WSL: la lista queda igual.
  $wslAfter = WslNames
  Check 'desinstalado: las distros de WSL no cambian (sin crear ni quitar ninguna)' ($wslBefore -ceq $wslAfter) "antes=[$wslBefore] despues=[$wslAfter]"
  if (($wslBefore -split ',') -cnotcontains 'Lazunox-Tareas') { Check 'desinstalado: no queda distro Lazunox-Tareas (no existia antes)' (($wslAfter -split ',') -cnotcontains 'Lazunox-Tareas') }
  Check 'desinstalado: carpeta de instalacion limpia' ($left -eq 0) "restos=$left"
  # El desinstalador (una copia en %TEMP%) quita la clave de registro y los accesos directos unos segundos DESPUES de la carpeta: se espera hasta 30 s
  # a que desaparezcan antes de darlos por restos (sin esa espera la prueba fallaba a veces aunque la desinstalacion fuera correcta).
  $t1 = Get-Date
  do {
    $reg2 = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue | Where-Object { (Get-ItemProperty $_.PSPath).DisplayName -like 'Lazunox*' }
    $lnk = @("$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Lazunox.lnk", "$env:USERPROFILE\Desktop\Lazunox.lnk") | Where-Object { Test-Path $_ }
    if (-not $reg2 -and -not $lnk) { break }
    Start-Sleep -Seconds 1
  } while (((Get-Date) - $t1).TotalSeconds -lt 30)
  Check 'desinstalado: sin clave de registro' (-not $reg2)
  Check 'desinstalado: sin accesos directos' (-not $lnk) ($lnk -join ',')
  Remove-Item -Recurse -Force $inst -ErrorAction SilentlyContinue
}
Cleanup
Remove-Item -Recurse -Force $ud -ErrorAction SilentlyContinue
Check 'sin procesos sobrantes al terminar' (-not (LazunoxProcs))
Log "FALLOS=$script:fail"
exit $script:fail
