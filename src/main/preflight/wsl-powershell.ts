/** Solo comandos fijos de preparación; ningún argumento viene del renderer ni de la IA. */
const quote = (s: string): string => "'" + s.replace(/'/g, "''") + "'"
export const encodedPowerShell = (script: string): string => Buffer.from(script, 'utf16le').toString('base64')

/** El hijo elevado comunica su código a la app sin redirigir un fichero de salida con privilegios. */
export function elevationScript(powershell: string, script: string): string {
  return `$ErrorActionPreference='Stop'; $env:PSModulePath=Join-Path $PSHOME 'Modules'; Set-Location $PSHOME; try {
    $p=Start-Process -FilePath ${quote(powershell)} -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand','${encodedPowerShell(script)}'); exit $p.ExitCode
  } catch { if ($_.Exception.NativeErrorCode -eq 1223 -or $_.Exception.InnerException.NativeErrorCode -eq 1223) { exit 1223 }; exit 1 }`
}

export function wslCommandScript(system32: string, mode: 'install' | 'update'): string {
  return `$ErrorActionPreference='Stop'; $env:PSModulePath=Join-Path $PSHOME 'Modules'; Set-Location $PSHOME; try {
    # WSL_UTF8: sin esto wsl.exe escribe UTF-16 y el aviso de reinicio no se reconoce. Con 'Stop', Windows PowerShell 5.1 convierte
    # cualquier línea de stderr de un programa nativo en excepción (2>&1): se baja a 'Continue' solo para esta llamada.
    $env:WSL_UTF8='1'; $ErrorActionPreference='Continue'
    $o=(& ${quote(system32 + '\\wsl.exe')} ${mode === 'update' ? '--update' : '--install --no-distribution'} 2>&1 | Out-String); $c=$LASTEXITCODE
    $ErrorActionPreference='Stop'
    if ($c -eq 3010 -or $c -eq 1641 -or $o -match '(?i)reboot|restart|reinici') { exit 3010 }; exit $c
  } catch { exit 1 }`
}

export function wslMsiScript(system32: string, path: string, sha256: string): string {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('invalid hash')
  return `$ErrorActionPreference='Stop'; $env:PSModulePath=Join-Path $PSHOME 'Modules'; Set-Location $PSHOME; try {
    $source=${quote(path)}; $expected='${sha256}'
    # Copia privada del administrador: la persona sin elevar no puede cambiar el MSI entre verificar y ejecutar.
    $dir=Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString())
    $acl=New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true,$false)
    $admin=New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544'); $acl.SetOwner($admin)
    foreach ($sid in @('S-1-5-32-544','S-1-5-18')) {
      $identity=New-Object System.Security.Principal.SecurityIdentifier($sid)
      $rule=New-Object System.Security.AccessControl.FileSystemAccessRule($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
      $acl.AddAccessRule($rule)
    }
    [IO.Directory]::CreateDirectory($dir,$acl) | Out-Null
    try {
      $msi=Join-Path $dir 'wsl.msi'; Copy-Item -LiteralPath $source -Destination $msi
      $fileAcl=Get-Acl -LiteralPath $msi; $fileAcl.SetOwner($admin); Set-Acl -LiteralPath $msi -AclObject $fileAcl
      if ((Get-FileHash -LiteralPath $msi -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { exit 13 }
      $feature=Get-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform
      $reboot=$feature.State -ne 'Enabled'
      if ($reboot) { $r=Enable-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform -All -NoRestart; $reboot=$true }
      $p=Start-Process -FilePath ${quote(system32 + '\\msiexec.exe')} -ArgumentList @('/i',('"'+$msi+'"'),'/passive','/norestart') -Wait -PassThru
      if ($p.ExitCode -eq 3010 -or $p.ExitCode -eq 1641 -or ($p.ExitCode -eq 0 -and $reboot)) { exit 3010 }; exit $p.ExitCode
    } finally { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue }
  } catch { exit 1 }`
}
