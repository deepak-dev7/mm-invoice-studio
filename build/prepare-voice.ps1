param([string]$VcRuntime = $env:INVOICE_VC_RUNTIME_DIR)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Utility')
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security')
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Archive')
Set-Location (Split-Path $PSScriptRoot)
$cache = (New-Item -ItemType Directory -Force 'tmp/voice-download').FullName
$runtime = (New-Item -ItemType Directory -Force 'voice-runtime').FullName

function Save-Asset($url, $file, $hash = '') {
  if ((Test-Path -LiteralPath $file) -and (!$hash -or (Get-FileHash -LiteralPath $file).Hash -eq $hash)) { return }
  $partial = $file + '.partial'
  curl.exe --fail --location --silent --show-error --retry 2 $url -o $partial
  if ($LASTEXITCODE -ne 0) { throw "Could not download $url" }
  if ($hash -and (Get-FileHash -LiteralPath $partial).Hash -ne $hash) { throw "SHA-256 mismatch for $file" }
  Move-Item -Force -LiteralPath $partial -Destination $file
}

function Copy-Changed($source, $destination) {
  $target = Join-Path $destination (Split-Path -Leaf $source)
  if (!(Test-Path -LiteralPath $target) -or (Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $target).Hash) {
    Copy-Item -Force -LiteralPath $source -Destination $target
  }
}

$models = Get-Content -Raw 'build/voice-models.json' | ConvertFrom-Json
foreach ($model in $models.PSObject.Properties) {
  Save-Asset "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$($model.Name)?download=true" (Join-Path $runtime $model.Name) $model.Value
}
$whisper = Join-Path $cache 'whisper-bin-x64.zip'
Save-Asset 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.3/whisper-bin-x64.zip' $whisper 'd824b1e37599f882b396e73f1ee0bfd5d0529f700314c48311dcbd00b803321d'
Expand-Archive -Force -LiteralPath $whisper -DestinationPath $cache
foreach ($file in @('whisper-cli.exe','whisper.dll','ggml.dll','ggml-base.dll','ggml-cpu.dll')) {
  Copy-Changed (Join-Path $cache "Release/$file") $runtime
}

$espeak = Join-Path $cache 'espeak-ng.msi'
Save-Asset 'https://github.com/espeak-ng/espeak-ng/releases/download/1.52.0/espeak-ng.msi' $espeak '7f673c709ea5dd579d3b5ebb98688cc575328a6ab7438d2bc405b88cedaeafb9'
$extract = Join-Path $cache 'espeak-extracted'
if (!(Test-Path -LiteralPath (Join-Path $extract 'eSpeak NG/espeak-ng.exe'))) {
  $msi = Start-Process msiexec.exe -ArgumentList ('/a "{0}" /qn TARGETDIR="{1}"' -f $espeak,$extract) -WindowStyle Hidden -Wait -PassThru
  if ($msi.ExitCode -ne 0) { throw "eSpeak NG administrative extraction failed ($($msi.ExitCode))." }
}
$engine = (New-Item -ItemType Directory -Force (Join-Path $runtime 'espeak')).FullName
foreach ($file in @('espeak-ng.exe','libespeak-ng.dll')) { Copy-Changed (Join-Path $extract "eSpeak NG/$file") $engine }
Copy-Item -Force -Recurse (Join-Path $extract 'eSpeak NG/espeak-ng-data') $engine
Save-Asset 'https://codeload.github.com/espeak-ng/espeak-ng/tar.gz/refs/tags/1.52.0' (Join-Path $runtime 'espeak-ng-1.52.0-source.tar.gz')
Save-Asset 'https://raw.githubusercontent.com/espeak-ng/espeak-ng/1.52.0/COPYING' (Join-Path $runtime 'espeak-COPYING.txt')
Save-Asset 'https://raw.githubusercontent.com/ggml-org/whisper.cpp/v1.8.3/LICENSE' (Join-Path $runtime 'whisper.cpp-LICENSE.txt')
Save-Asset 'https://raw.githubusercontent.com/openai/whisper/v20240930/LICENSE' (Join-Path $runtime 'whisper-model-LICENSE.txt')

if (!$VcRuntime) { $VcRuntime = Join-Path $env:WINDIR 'System32' }
foreach ($file in @('msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll','vcomp140.dll')) {
  $source = Join-Path $VcRuntime $file
  $auth = Get-AuthenticodeSignature -LiteralPath $source
  if ($auth.Status -ne 'Valid' -or $auth.SignerCertificate.Subject -notmatch 'Microsoft') {
    throw "Supply Microsoft-signed x64 redistributable DLLs with INVOICE_VC_RUNTIME_DIR ($file)."
  }
  Copy-Changed $source $runtime
  if ($file -ne 'vcomp140.dll') { Copy-Changed $source $engine }
}
