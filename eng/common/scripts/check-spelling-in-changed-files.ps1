[CmdletBinding()]
param (
  [string] $CspellConfigPath = "$PSScriptRoot/../../../.vscode/cspell.json",
  [string] $SpellCheckRoot = "$PSScriptRoot/../../..",
  [string] $SourceCommittish = "HEAD",
  [string] $TargetCommittish = ("origin/${env:SYSTEM_PULLREQUEST_TARGETBRANCH}" -replace "refs/heads/")
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3.0

if (!$TargetCommittish -or $TargetCommittish -eq "origin/") {
  throw "Specify TargetCommittish or set SYSTEM_PULLREQUEST_TARGETBRANCH."
}
if ($env:SYSTEM_PULLREQUEST_SOURCECOMMITID -and !$PSBoundParameters.ContainsKey("SourceCommittish")) {
  $SourceCommittish = $env:SYSTEM_PULLREQUEST_SOURCECOMMITID
}

$CspellConfigPath = (Resolve-Path $CspellConfigPath).Path
$SpellCheckRoot = (Resolve-Path $SpellCheckRoot).Path
$spellingTools = (Resolve-Path "$PSScriptRoot/../spelling").Path

Push-Location $SpellCheckRoot
try {
  $changedFiles = @(git -c core.quotepath=off -c i18n.logoutputencoding=utf-8 diff `
    "$TargetCommittish...$SourceCommittish" --name-only --diff-filter=d)
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }
  if ($changedFiles.Count -eq 0) {
    Write-Host "No changed files to spell check."
    exit 0
  }

  npm --prefix $spellingTools ci --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }
  npm --prefix $spellingTools exec --no -- cspell --version
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }
  $changedFiles | npm --prefix $spellingTools exec --no -- cspell lint `
    --config $CspellConfigPath --root $SpellCheckRoot `
    --no-must-find-files --file-list stdin
  exit $LASTEXITCODE
}
finally {
  Pop-Location
}
