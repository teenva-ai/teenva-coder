# Build Teenva Coder on this Windows machine, then copy the installer to the download server.
#
# Usage (PowerShell):
#   $env:TEENVA_DEPLOY_HOST = "192.168.29.137"   # or your public SSH host
#   .\scripts\deploy\publish-windows.ps1
#
# Optional environment:
#   TEENVA_DEPLOY_USER   default: teenva
#   TEENVA_DEPLOY_PORT   default: 22
#   TEENVA_DEPLOY_DIR    default: /ai-storage/downloads/teenva-coder
#   TEENVA_DEPLOY_KEY    optional path to an SSH private key (-i)
#   TEENVA_ARCH          x64 or arm64 (default: this PC's CPU)
#   TEENVA_SKIP_INSTALL  set to 1 to skip pnpm install
#   TEENVA_SKIP_BUILD    set to 1 to upload an existing .exe only
#   TEENVA_EXE_PATH      path to an existing .exe when TEENVA_SKIP_BUILD=1
#
# Needs: Node.js 24, pnpm 12.26, Visual Studio C++ tools, OpenSSH Client (scp/ssh).
# The login page at https://ai.teenvaai.in/auth turns the Windows button on
# as soon as an .exe/.msi (or a file with windows/win32 in the name) lands in
# TEENVA_DEPLOY_DIR.

$ErrorActionPreference = "Stop"

function Die([string]$Message) {
	Write-Error $Message
	exit 1
}

function Need([string]$Command) {
	if (-not (Get-Command $Command -ErrorAction SilentlyContinue)) {
		Die "missing command: $Command"
	}
}

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$ParentDir = Split-Path $RepoRoot -Parent
Set-Location $RepoRoot

$DeployHost = $env:TEENVA_DEPLOY_HOST
$DeployUser = if ($env:TEENVA_DEPLOY_USER) { $env:TEENVA_DEPLOY_USER } else { "teenva" }
$DeployPort = if ($env:TEENVA_DEPLOY_PORT) { $env:TEENVA_DEPLOY_PORT } else { "22" }
$DeployDir = if ($env:TEENVA_DEPLOY_DIR) { $env:TEENVA_DEPLOY_DIR } else { "/ai-storage/downloads/teenva-coder" }
$DeployKey = $env:TEENVA_DEPLOY_KEY

if (-not $IsWindows -and $env:OS -notlike "*Windows*") {
	Die "run this script on Windows"
}
if (-not $DeployHost) {
	Die "set TEENVA_DEPLOY_HOST to the SSH host of the Teenva server"
}

Need scp
Need ssh
Need node
Need pnpm

$DefaultArch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
$Arch = if ($env:TEENVA_ARCH) { $env:TEENVA_ARCH } else { $DefaultArch }
if ($Arch -ne "x64" -and $Arch -ne "arm64") {
	Die "TEENVA_ARCH must be x64 or arm64 (got $Arch)"
}

$Version = node -p "require('./package.json').version"
$RemoteName = "TeenvaCoder-windows-$Arch-$Version.exe"
$StagingDir = Join-Path $RepoRoot ".build\teenva-publish\windows"
$AppDir = Join-Path $ParentDir "VSCode-win32-$Arch"
$SetupDir = Join-Path $RepoRoot ".build\win32-$Arch\user-setup"
$SetupExe = Join-Path $SetupDir "VSCodeSetup.exe"
$LocalExe = Join-Path $StagingDir $RemoteName

$SshTarget = "$DeployUser@$DeployHost"
$SshArgs = @("-p", $DeployPort, "-o", "StrictHostKeyChecking=accept-new")
$ScpArgs = @("-P", $DeployPort, "-o", "StrictHostKeyChecking=accept-new")
if ($DeployKey) {
	$SshArgs += @("-i", $DeployKey)
	$ScpArgs += @("-i", $DeployKey)
}

function Invoke-Remote([string]$RemoteCommand) {
	& ssh @SshArgs $SshTarget $RemoteCommand
	if ($LASTEXITCODE -ne 0) {
		Die "ssh failed: $RemoteCommand"
	}
}

function Upload-File([string]$Source, [string]$DestName) {
	Write-Host "==> ensuring remote download folder exists"
	Invoke-Remote "mkdir -p '$DeployDir'"
	Write-Host "==> uploading $DestName"
	& scp @ScpArgs $Source "${SshTarget}:${DeployDir}/${DestName}.partial"
	if ($LASTEXITCODE -ne 0) {
		Die "scp failed"
	}
	Invoke-Remote "mv '${DeployDir}/${DestName}.partial' '${DeployDir}/${DestName}'"
	Invoke-Remote "ls -lh '${DeployDir}/${DestName}'"
}

if ($env:TEENVA_SKIP_BUILD -eq "1") {
	$SrcExe = $env:TEENVA_EXE_PATH
	if (-not $SrcExe) {
		Die "TEENVA_SKIP_BUILD=1 needs TEENVA_EXE_PATH"
	}
	if (-not (Test-Path $SrcExe)) {
		Die "installer not found: $SrcExe"
	}
	Upload-File $SrcExe $RemoteName
	Write-Host "==> done. Open https://ai.teenvaai.in/auth — Windows should be downloadable."
	exit 0
}

$NodeMajor = node -p "process.versions.node.split('.')[0]"
if ($NodeMajor -ne "24") {
	Die "Node.js 24 is required (see .nvmrc). Current: $(node -v)"
}

if ($env:TEENVA_SKIP_INSTALL -ne "1") {
	Write-Host "==> pnpm install"
	pnpm install
	if ($LASTEXITCODE -ne 0) {
		Die "pnpm install failed"
	}
}

Write-Host "==> building Teenva Coder for win32-$Arch"
pnpm run gulp "vscode-win32-$Arch-min"
if ($LASTEXITCODE -ne 0) {
	Die "gulp package failed"
}
if (-not (Test-Path $AppDir)) {
	Die "build finished but the app folder is missing: $AppDir"
}

Write-Host "==> building Windows user installer"
pnpm run gulp "vscode-win32-$Arch-user-setup"
if ($LASTEXITCODE -ne 0) {
	Die "Windows setup packaging failed"
}
if (-not (Test-Path $SetupExe)) {
	Die "installer was not created at $SetupExe"
}

New-Item -ItemType Directory -Force -Path $StagingDir | Out-Null
Copy-Item -Force $SetupExe $LocalExe

Upload-File $LocalExe $RemoteName
Write-Host "==> done. Open https://ai.teenvaai.in/auth — Windows should be downloadable."
