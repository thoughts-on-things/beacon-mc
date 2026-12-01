# Beacon CLI installer for Windows (PowerShell).
#
# The PowerShell sibling of install.sh: same token-free, Docker-image-extraction
# model. Beacon's container images are public on GHCR, so this pulls the public
# `cli` image and extracts the prebuilt app (a flat, symlink-free node_modules +
# dist) onto the host. No GitHub token, no `npm install` — just Docker + Node 20+.
#
# Run it:
#   irm https://beacon-mc.io/install.ps1 | iex
#
# Pin a version explicitly:
#   $env:BEACON_CLI_VERSION = "0.31.1"; irm https://beacon-mc.io/install.ps1 | iex
#
# The CLI's own self-update runs this same script on Windows (see self-update.ts),
# always passing BEACON_CLI_VERSION.

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

function Get-EnvOrDefault([string]$name, [string]$fallback) {
  $value = [Environment]::GetEnvironmentVariable($name)
  if ([string]::IsNullOrWhiteSpace($value)) { return $fallback }
  return $value
}

$repo       = Get-EnvOrDefault "BEACON_REPO" "thoughts-on-things/beacon"
# BEACON_IMAGE_REGISTRY selects the registry host. Default: registry.beacon-mc.io
# (Beacon's own registry; anonymous pull). Set it to ghcr.io to fall back to
# GHCR. BEACON_CLI_IMAGE_REPO still overrides the entire repo path.
$registry   = Get-EnvOrDefault "BEACON_IMAGE_REGISTRY" "registry.beacon-mc.io"
$imageRepo  = Get-EnvOrDefault "BEACON_CLI_IMAGE_REPO" "$registry/$repo/cli"
$installDir = Get-EnvOrDefault "BEACON_INSTALL_DIR" (Join-Path $env:LOCALAPPDATA "Programs\beacon-cli")
$binDir     = Get-EnvOrDefault "BEACON_BIN_DIR" (Join-Path $env:LOCALAPPDATA "beacon-cli\bin")

# The hosted installer rewrites this placeholder with the current release. A raw
# copy (the one bundled in the image for self-update) leaves it untouched, and
# self-update always passes BEACON_CLI_VERSION, so the placeholder is unused.
$defaultVersion = "@BEACON_CLI_DEFAULT_VERSION@"
if ($defaultVersion -match "BEACON_CLI_DEFAULT_VERSION" -or $defaultVersion -eq "latest" -or $defaultVersion -eq "") {
  $defaultVersion = ""
}

function Fail([string]$message) {
  Write-Error $message
  exit 1
}

function Require-Command([string]$name, [string]$hint) {
  if (-not (Get-Command $name -ErrorAction SilentlyContinue)) {
    Fail $hint
  }
}

Write-Host ""
Write-Host "  Beacon CLI installer" -ForegroundColor Green
Write-Host ""

$version = Get-EnvOrDefault "BEACON_CLI_VERSION" $defaultVersion
if ([string]::IsNullOrWhiteSpace($version)) {
  Fail "Set `$env:BEACON_CLI_VERSION = '<x.y.z>', or install via https://beacon-mc.io/install.ps1"
}
$version = $version.TrimStart("v")

Require-Command "docker" "Docker is required to install Beacon (it runs the server stack). Install Docker Desktop, then re-run this installer."
Require-Command "node" "Node.js 20+ is required to run the Beacon CLI. Install Node, then re-run this installer."

$major = (& node -p "Number(process.versions.node.split('.')[0])") 2>$null
if (-not ($major -as [int]) -or [int]$major -lt 20) {
  Fail "Node.js 20+ is required; found $(& node -v 2>$null)."
}

$image = "${imageRepo}:${version}"

Write-Host "  Pulling Beacon CLI $version ..."
& docker pull $image
if ($LASTEXITCODE -ne 0) { Fail "Could not pull $image." }

# Extract the prebuilt app from the image. The hoisted node_modules is flat and
# symlink-free, so `docker cp` recreates it cleanly on NTFS (no Developer Mode).
Write-Host "  Installing to $installDir ..."
$cid = (& docker create $image).Trim()
if ([string]::IsNullOrWhiteSpace($cid)) { Fail "Could not create a container from $image." }
try {
  if (Test-Path $installDir) { Remove-Item -Recurse -Force $installDir }
  New-Item -ItemType Directory -Force -Path $installDir | Out-Null
  New-Item -ItemType Directory -Force -Path $binDir | Out-Null
  # `docker cp <cid>:/app/. <dir>` copies the contents of /app into <dir>.
  & docker cp "${cid}:/app/." $installDir
  if ($LASTEXITCODE -ne 0) { Fail "docker cp failed extracting the CLI image." }
}
finally {
  & docker rm -f $cid 2>$null | Out-Null
}

$entry = Join-Path $installDir "packages\cli\dist\index.js"
if (-not (Test-Path $entry)) {
  Fail "Install failed: $entry not found in the CLI image."
}

# Shim: a .cmd works from cmd.exe, PowerShell, and Windows Terminal alike.
$shim = Join-Path $binDir "beacon.cmd"
@"
@echo off
node "$entry" %*
"@ | Set-Content -Path $shim -Encoding ASCII

# Smoke-test the extracted binary so a broken extraction fails loudly here.
& node $entry --version | Out-Null
if ($LASTEXITCODE -ne 0) {
  Fail "Install failed: extracted CLI did not run (node $entry --version)."
}

# Put the shim on the user PATH (idempotent; no elevation, current user only).
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$onPath = $userPath -split ";" | Where-Object { $_.TrimEnd("\") -ieq $binDir.TrimEnd("\") }
if (-not $onPath) {
  $newPath = if ([string]::IsNullOrEmpty($userPath)) { $binDir } else { "$userPath;$binDir" }
  [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
  $env:Path = "$env:Path;$binDir"
  Write-Host "  Added $binDir to your user PATH (restart your terminal to pick it up)." -ForegroundColor DarkGray
}

Write-Host ""
Write-Host "  Beacon CLI $version is ready." -ForegroundColor Green
Write-Host "  $shim" -ForegroundColor DarkGray
Write-Host ""
Write-Host "  Next:  beacon   # guided setup + deploy"
Write-Host ""
