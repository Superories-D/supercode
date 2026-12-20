param([switch]$RequireSigned)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
Push-Location $project
try {
  if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'Windows release verification requires Windows.' }
  Get-ChildItem (Join-Path $project 'scripts/windows/*.ps1') | ForEach-Object {
    $parseErrors = $null
    [Management.Automation.Language.Parser]::ParseFile($_.FullName, [ref]$null, [ref]$parseErrors) | Out-Null
    if ($parseErrors) { throw ($parseErrors | Out-String) }
  }
  & node scripts/windows-release.mjs verify
  if ($LASTEXITCODE -ne 0) { throw 'Build/source inventory verification failed.' }
  $version = (Get-Content package.json -Raw | ConvertFrom-Json).version
  $checksums = Join-Path $project "release/Supercode-$version-Windows-SHA256SUMS.txt"
  if (-not (Test-Path -LiteralPath $checksums)) { throw 'Run npm run package:win to produce release checksums first.' }
  $result = @()
  $remaining = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
  [void]$remaining.Add("Supercode-Setup-$version-x64.exe")
  [void]$remaining.Add("Supercode-Portable-$version-x64.exe")
  foreach ($line in (Get-Content -LiteralPath $checksums)) {
    if ($line -notmatch '^([a-f0-9]{64})  (Supercode-(?:Setup|Portable)-[a-zA-Z0-9.-]+-x64\.exe)$') { throw 'Invalid checksum inventory line.' }
    $expected = $Matches[1]
    $name = $Matches[2]
    if (-not $remaining.Remove($name)) { throw 'Unexpected, duplicate, or stale installer in checksum inventory.' }
    $file = Join-Path (Join-Path $project 'release') $name
    $actual = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw "Checksum mismatch: $name" }
    $signature = Get-AuthenticodeSignature -LiteralPath $file
    if ($RequireSigned -and $signature.Status -ne 'Valid') { throw "A valid publisher signature is required: $name" }
    $result += [PSCustomObject]@{ file=$name; sha256=$actual; signatureStatus=[string]$signature.Status }
  }
  if ($result.Count -ne 2 -or $remaining.Count -ne 0) { throw 'Both Setup and Portable artifacts must be present.' }
  $report = [PSCustomObject]@{ schemaVersion=1; version=$version; platform='win32'; requireSigned=[bool]$RequireSigned; artifacts=$result; checkedAt=[DateTime]::UtcNow.ToString('o') }
  $report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $project "release/Supercode-$version-Windows-verification.json") -Encoding UTF8
  $report | ConvertTo-Json -Depth 6
} finally { Pop-Location }
