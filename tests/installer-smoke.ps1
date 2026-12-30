param([Parameter(Mandatory=$true)][string]$Setup,[string]$PreviousSetup)
$ErrorActionPreference='Stop'
$installer=(Resolve-Path -LiteralPath $Setup).Path
$existing=Get-ItemProperty 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/*' -ErrorAction SilentlyContinue | Where-Object DisplayName -eq 'M.M INVOICE STUDIO'
if ($existing) { throw 'An existing Invoice Studio installation was found. Use a clean Windows profile to test setup.' }
$trial=Join-Path ([IO.Path]::GetTempPath()) ('invoice-install-test-'+[guid]::NewGuid().ToString('N'))
try {
  $initial=if($PreviousSetup){(Resolve-Path -LiteralPath $PreviousSetup).Path}else{$installer}
  $install=Start-Process -FilePath $initial -ArgumentList '/S',"/D=$trial" -WindowStyle Hidden -Wait -PassThru
  if ($install.ExitCode -ne 0) { throw "Installer exited with $($install.ExitCode)." }
  $env:INVOICE_STUDIO_TEST_EXE=Join-Path $trial 'MMInvoiceStudio.exe'
  $env:INVOICE_STUDIO_TEST_SETUP=$installer
  if (!(Test-Path -LiteralPath $env:INVOICE_STUDIO_TEST_EXE)) { throw 'Installed application is missing.' }
  foreach($folder in @([Environment]::GetFolderPath('DesktopDirectory'),[Environment]::GetFolderPath('Programs'))) {
    $shortcut=Get-ChildItem -LiteralPath $folder -Filter 'M.M INVOICE STUDIO.lnk' -Recurse -ErrorAction SilentlyContinue
    if (!$shortcut) { throw "Missing Invoice Studio shortcut in $folder." }
  }
  node tests/windows-smoke.cjs
  if ($LASTEXITCODE -ne 0) { throw 'Installed application failed the Windows smoke test.' }
  node tests/voice-windows.cjs
  if ($LASTEXITCODE -ne 0) { throw 'Installed application failed the voice smoke test.' }
  if ($PreviousSetup) { Write-Output 'NSIS upgrade from the previous release, shortcuts, billing data and offline voice verified.' }
  else { Write-Output 'NSIS installation, shortcuts, billing data, same-version reinstall and offline voice verified.' }
} finally {
  $uninstaller=Join-Path $trial 'Uninstall MMInvoiceStudio.exe'
  if (Test-Path -LiteralPath $uninstaller) {
    $uninstall=Start-Process -FilePath $uninstaller -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru
    if ($uninstall.ExitCode -ne 0) { throw "Uninstaller exited with $($uninstall.ExitCode)." }
    if(Test-Path -LiteralPath (Join-Path $trial 'MMInvoiceStudio.exe')) {throw 'The installed executable was not removed.'}
    Write-Output 'Silent uninstall verified.'
  }
  Remove-Item Env:INVOICE_STUDIO_TEST_EXE,Env:INVOICE_STUDIO_TEST_SETUP -ErrorAction SilentlyContinue
}
