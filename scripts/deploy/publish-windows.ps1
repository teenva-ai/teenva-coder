# Build Teenva Coder on this Windows machine, then copy the installer to the download server.
#
# Usage (PowerShell):
#   .\scripts\deploy\publish-windows.ps1
#
# The script asks for:
#   1) SSH username
#   2) Server IP or host
#   3) SSH password
# Leave a prompt blank to use the matching value from scripts/deploy/.env
#
# Optional environment (used when the matching prompt is left blank):
#   TEENVA_DEPLOY_USER, TEENVA_DEPLOY_HOST, TEENVA_DEPLOY_PASSWORD
#   TEENVA_DEPLOY_PORT   default: 22
#   TEENVA_DEPLOY_DIR    default: /ai-storage/downloads/teenva-coder
#   TEENVA_ARCH          x64 or arm64 (default: this PC's CPU)
#   TEENVA_SKIP_INSTALL  set to 1 to skip pnpm install
#   TEENVA_SKIP_BUNDLE   set to 1 to skip esbuild and only re-package/patch (needs out-vscode-min)
#   TEENVA_SKIP_BUILD    set to 1 to upload an existing .exe only
#   TEENVA_EXE_PATH      path to an existing .exe when TEENVA_SKIP_BUILD=1
#
# Uses password login only (no SSH key) through OpenSSH's SSH_ASKPASS.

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

$PassFile = $null
$AskPassFile = $null
$DeployEnvFile = Join-Path $PSScriptRoot ".env"

function Import-DeployEnvFile {
	if (-not (Test-Path $DeployEnvFile)) {
		return
	}
	Get-Content -Path $DeployEnvFile | ForEach-Object {
		$line = $_.TrimEnd("`r")
		if ([string]::IsNullOrWhiteSpace($line) -or $line.TrimStart().StartsWith("#")) {
			return
		}
		if ($line -match '^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
			$key = $Matches[1]
			$value = $Matches[2]
			if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
				$value = $value.Substring(1, $value.Length - 2)
			}
			$existing = [Environment]::GetEnvironmentVariable($key)
			if ([string]::IsNullOrEmpty($existing)) {
				[Environment]::SetEnvironmentVariable($key, $value)
				Set-Item -Path "Env:$key" -Value $value
			}
		}
	}
}

function Read-DeployValue([string]$Label, [string]$Fallback, [switch]$Secret) {
	$hint = ""
	if (-not [string]::IsNullOrEmpty($Fallback)) {
		if ($Secret) {
			$hint = " [saved]"
		} else {
			$hint = " [$Fallback]"
		}
	}
	if ($Secret) {
		$secure = Read-Host "$Label$hint" -AsSecureString
		$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
		try {
			$entered = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
		} finally {
			[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
		}
	} else {
		$entered = Read-Host "$Label$hint"
	}
	if ([string]::IsNullOrWhiteSpace($entered)) {
		return $Fallback
	}
	return $entered
}

function Clear-DeploySecrets {
	if ($PassFile -and (Test-Path $PassFile)) {
		Remove-Item -Force $PassFile -ErrorAction SilentlyContinue
	}
	if ($AskPassFile -and (Test-Path $AskPassFile)) {
		Remove-Item -Force $AskPassFile -ErrorAction SilentlyContinue
	}
	Remove-Item Env:TEENVA_SSH_PASSWORD -ErrorAction SilentlyContinue
	Remove-Item Env:SSH_ASKPASS -ErrorAction SilentlyContinue
	Remove-Item Env:SSH_ASKPASS_REQUIRE -ErrorAction SilentlyContinue
}

trap {
	Clear-DeploySecrets
	break
}

function Read-DeployLogin {
	Import-DeployEnvFile
	$script:DeployPort = if ($env:TEENVA_DEPLOY_PORT) { $env:TEENVA_DEPLOY_PORT } else { "22" }
	$script:DeployDir = if ($env:TEENVA_DEPLOY_DIR) { $env:TEENVA_DEPLOY_DIR } else { "/ai-storage/downloads/teenva-coder" }

	$userFallback = if ($env:TEENVA_DEPLOY_USER) { $env:TEENVA_DEPLOY_USER } else { "teenva" }
	$hostFallback = if ($env:TEENVA_DEPLOY_HOST) { $env:TEENVA_DEPLOY_HOST } else { "" }
	$passwordFallback = if ($env:TEENVA_DEPLOY_PASSWORD) { $env:TEENVA_DEPLOY_PASSWORD } else { "" }

	Write-Host "Press Enter to use the saved value from scripts/deploy/.env"
	$script:DeployUser = Read-DeployValue "SSH username" $userFallback
	if ([string]::IsNullOrWhiteSpace($script:DeployUser)) {
		Die "SSH username is required"
	}

	$script:DeployHost = Read-DeployValue "Server IP or host" $hostFallback
	if ([string]::IsNullOrWhiteSpace($script:DeployHost)) {
		Die "server IP or host is required"
	}

	$script:DeployPassword = Read-DeployValue "SSH password" $passwordFallback -Secret
	if ([string]::IsNullOrEmpty($script:DeployPassword)) {
		Die "SSH password is required"
	}
}

function Setup-PasswordSsh {
	$script:SshTarget = "$DeployUser@$DeployHost"
	$script:SshArgs = @(
		"-p", $DeployPort,
		"-o", "StrictHostKeyChecking=accept-new",
		"-o", "PreferredAuthentications=password",
		"-o", "PubkeyAuthentication=no",
		"-o", "NumberOfPasswordPrompts=1",
		"-o", "IdentitiesOnly=yes"
	)
	$script:ScpArgs = @(
		"-P", $DeployPort,
		"-o", "StrictHostKeyChecking=accept-new",
		"-o", "PreferredAuthentications=password",
		"-o", "PubkeyAuthentication=no",
		"-o", "NumberOfPasswordPrompts=1",
		"-o", "IdentitiesOnly=yes"
	)

	$script:PassFile = Join-Path $env:TEMP ("teenva-ssh-pass-" + $PID + ".txt")
	$script:AskPassFile = Join-Path $env:TEMP ("teenva-ssh-askpass-" + $PID + ".cmd")
	[System.IO.File]::WriteAllText($PassFile, $DeployPassword)
	$cmd = "@echo off`r`ntype `"$PassFile`""
	[System.IO.File]::WriteAllText($AskPassFile, $cmd)
	$env:SSH_ASKPASS = $AskPassFile
	$env:SSH_ASKPASS_REQUIRE = "force"
	# OpenSSH on Windows only calls ASKPASS when it believes a display exists.
	if (-not $env:DISPLAY) {
		$env:DISPLAY = "1"
	}
}

function Invoke-Remote([string]$RemoteCommand) {
	# Redirect stdin so ssh will not try an interactive password prompt.
	$null | & ssh @SshArgs $SshTarget $RemoteCommand
	if ($LASTEXITCODE -ne 0) {
		Die "ssh failed: $RemoteCommand"
	}
}

function Upload-File([string]$Source, [string]$DestName) {
	Write-Host "==> ensuring remote download folder exists"
	Invoke-Remote "mkdir -p '$DeployDir'"
	Write-Host "==> uploading $DestName"
	$null | & scp @ScpArgs $Source "${SshTarget}:${DeployDir}/${DestName}.partial"
	if ($LASTEXITCODE -ne 0) {
		Die "scp failed"
	}
	Invoke-Remote "mv '${DeployDir}/${DestName}.partial' '${DeployDir}/${DestName}'"
	Invoke-Remote "ls -lh '${DeployDir}/${DestName}'"
}

if (-not $IsWindows -and $env:OS -notlike "*Windows*") {
	Die "run this script on Windows"
}

Need scp
Need ssh
Need node
Need pnpm

function Ensure-SignToolPath {
	if (Get-Command signtool.exe -ErrorAction SilentlyContinue) {
		return
	}
	$kitsBin = Join-Path ${env:ProgramFiles(x86)} "Windows Kits\10\bin"
	if (-not (Test-Path $kitsBin)) {
		Die "signtool.exe not found. Install the Windows 10/11 SDK (Signing Tools) from Visual Studio Installer."
	}
	$archDir = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
	$found = Get-ChildItem -Path $kitsBin -Directory -ErrorAction SilentlyContinue |
		Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
		Sort-Object { [version]$_.Name } -Descending |
		ForEach-Object {
			$candidate = Join-Path $_.FullName (Join-Path $archDir "signtool.exe")
			if (Test-Path $candidate) { $candidate }
		} |
		Select-Object -First 1
	if (-not $found) {
		Die "signtool.exe not found under Windows Kits. Install the Windows SDK Signing Tools component."
	}
	$env:Path = (Split-Path $found -Parent) + ";" + $env:Path
	Write-Host "==> using signtool at $found"
}

Ensure-SignToolPath

$DefaultArch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
$Arch = if ($env:TEENVA_ARCH) { $env:TEENVA_ARCH } else { $DefaultArch }
if ($Arch -ne "x64" -and $Arch -ne "arm64") {
	Die "TEENVA_ARCH must be x64 or arm64 (got $Arch)"
}

Write-Host "Teenva Coder Windows publish"
Write-Host "Enter the SSH login for the download server."
Read-DeployLogin
Setup-PasswordSsh

$Version = node -p "require('./package.json').version"
$RemoteName = "TeenvaCoder-windows-$Arch-$Version.exe"
$StagingDir = Join-Path $RepoRoot ".build\teenva-publish\windows"
$AppDir = Join-Path $ParentDir "Teenva-Coder-win32-$Arch"
$SetupDir = Join-Path $RepoRoot ".build\win32-$Arch\user-setup"
$SetupExe = Join-Path $SetupDir "TeenvaCoderSetup.exe"
$LocalExe = Join-Path $StagingDir $RemoteName

try {
	if ($env:TEENVA_SKIP_BUILD -eq "1") {
		$SrcExe = $env:TEENVA_EXE_PATH
		if (-not $SrcExe) {
			Die "TEENVA_SKIP_BUILD=1 needs TEENVA_EXE_PATH"
		}
		if (-not (Test-Path $SrcExe)) {
			Die "installer not found: $SrcExe"
		}
		Upload-File $SrcExe $RemoteName
		Write-Host "==> done. Open https://ai.teenvaai.in/auth - Windows should be downloadable."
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

	if ($env:TEENVA_SKIP_BUNDLE -eq "1") {
		Write-Host "==> re-packaging Teenva Coder for win32-$Arch (skipping esbuild bundle)"
		pnpm run gulp "vscode-win32-$Arch-min-ci"
	} else {
		Write-Host "==> building Teenva Coder for win32-$Arch"
		pnpm run gulp "vscode-win32-$Arch-min"
	}
	if ($LASTEXITCODE -ne 0) {
		Die "gulp package failed"
	}
	if (-not (Test-Path $AppDir)) {
		Die "build finished but the app folder is missing: $AppDir"
	}

	Write-Host "==> copying Windows inno updater tools"
	pnpm run gulp "vscode-win32-$Arch-inno-updater"
	if ($LASTEXITCODE -ne 0) {
		Die "inno updater copy failed"
	}
	$InnoUpdater = Join-Path $AppDir "tools\inno_updater.exe"
	if (-not (Test-Path $InnoUpdater)) {
		Die "inno updater missing after copy: $InnoUpdater"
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
	Write-Host "==> done. Open https://ai.teenvaai.in/auth - Windows should be downloadable."
} finally {
	Clear-DeploySecrets
}
