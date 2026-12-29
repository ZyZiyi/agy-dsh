param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ForwardArgs
)

$ErrorActionPreference = "Stop"
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js (>= 18.14.1) is required. Please install Node.js first: https://nodejs.org/"
  exit 1
}

& node (Join-Path $PSScriptRoot "scripts\install.mjs") @ForwardArgs
exit $LASTEXITCODE
