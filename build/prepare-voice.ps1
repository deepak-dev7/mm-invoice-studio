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

$piper = (New-Item -ItemType Directory -Force (Join-Path $runtime 'piper')).FullName
$piperZip = Join-Path $cache 'piper_windows_amd64.zip'
Save-Asset 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip' $piperZip 'f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea'
$piperExtract = Join-Path $cache 'piper-extracted'
Expand-Archive -Force -LiteralPath $piperZip -DestinationPath $piperExtract
foreach ($file in @('piper.exe','piper_phonemize.dll','espeak-ng.dll','onnxruntime.dll','onnxruntime_providers_shared.dll')) {
  Copy-Changed (Join-Path $piperExtract "piper/$file") $piper
}
Copy-Item -Force -Recurse (Join-Path $piperExtract 'piper/espeak-ng-data') $piper
$tamil = 'https://huggingface.co/tinisoft/piper-ta_IN-rasa_female-medium/resolve/89e15edafc8b31e66ddf25f2adbe3bd3f20a9496'
Save-Asset "$tamil/ta_IN-rasa_female-medium.onnx?download=true" (Join-Path $piper 'ta_IN-rasa_female-medium.onnx') '1befd7c4034429cecf3143d5eab4810b29833420aedb951bef4092779d074d59'
Save-Asset "$tamil/ta_IN-rasa_female-medium.onnx.json" (Join-Path $piper 'ta_IN-rasa_female-medium.onnx.json') 'e49a5f947bfe64bc232d9f900a163b3b771b812780fd8efe0d411a3d8f4b4ee2'
Save-Asset "$tamil/README.md" (Join-Path $piper 'tamil-MODEL_CARD.txt')
$english = 'https://huggingface.co/rhasspy/piper-voices/resolve/b35e8d70c72a6e090b48d2886a80bce91d8a9593/en/en_US/ljspeech/medium'
Save-Asset "$english/en_US-ljspeech-medium.onnx?download=true" (Join-Path $piper 'lj-med.onnx') '6f52a751e2349abe7a76735eb09dc1875298c77ea2342ffd2fef79ff81b87f22'
Save-Asset "$english/en_US-ljspeech-medium.onnx.json" (Join-Path $piper 'lj-med.onnx.json') '141d612cc0a95ed7efc1ca936b845c2364967f2e9217c5dbfcf69fc4d6c65860'
Save-Asset 'https://codeload.github.com/rhasspy/piper/tar.gz/refs/tags/2023.11.14-2' (Join-Path $piper 'piper-source.tar.gz')
Save-Asset 'https://codeload.github.com/rhasspy/piper-phonemize/tar.gz/fccd4f335aa68ac0b72600822f34d84363daa2bf' (Join-Path $piper 'piper-phonemize-source.tar.gz')
Save-Asset 'https://codeload.github.com/rhasspy/espeak-ng/tar.gz/0f65aa301e0d6bae5e172cc74197d32a6182200f' (Join-Path $piper 'piper-espeak-source.tar.gz')
Save-Asset 'https://raw.githubusercontent.com/microsoft/onnxruntime/v1.14.1/LICENSE' (Join-Path $piper 'onnxruntime-LICENSE.txt')
Save-Asset 'https://raw.githubusercontent.com/microsoft/onnxruntime/v1.14.1/ThirdPartyNotices.txt' (Join-Path $piper 'onnxruntime-ThirdPartyNotices.txt')
Copy-Changed (Join-Path $PSScriptRoot 'piper-voices-NOTICE.txt') $piper

if (!$VcRuntime) { $VcRuntime = Join-Path $env:WINDIR 'System32' }
foreach ($file in @('msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll','vcomp140.dll')) {
  $source = Join-Path $VcRuntime $file
  $auth = Get-AuthenticodeSignature -LiteralPath $source
  if ($auth.Status -ne 'Valid' -or $auth.SignerCertificate.Subject -notmatch 'Microsoft') {
    throw "Supply Microsoft-signed x64 redistributable DLLs with INVOICE_VC_RUNTIME_DIR ($file)."
  }
  Copy-Changed $source $runtime
  if ($file -ne 'vcomp140.dll') { Copy-Changed $source $engine }
  Copy-Changed $source $piper
}
