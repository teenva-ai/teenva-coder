# Publish Teenva Coder installers

These scripts build Teenva Coder on the machine you run them on, then copy the installer to the Teenva server over SSH. The login page at `https://ai.teenvaai.in/auth` reads `/ai-storage/downloads/teenva-coder` and turns each OS button on when a matching file is present.

| Script | Run on | Produces |
| --- | --- | --- |
| `publish-macos.sh` | macOS | `TeenvaCoder-macos-{arch}-{version}.dmg` |
| `publish-windows.ps1` | Windows | `TeenvaCoder-windows-{arch}-{version}.exe` |

Ubuntu packages are built on the Linux server itself (not with these scripts).

## Shared settings

```bash
export TEENVA_DEPLOY_HOST=192.168.29.137   # SSH host of this Teenva server
export TEENVA_DEPLOY_USER=teenva           # optional, default teenva
export TEENVA_DEPLOY_PORT=22               # optional
export TEENVA_DEPLOY_DIR=/ai-storage/downloads/teenva-coder
# export TEENVA_DEPLOY_KEY=~/.ssh/id_ed25519
```

Use an SSH key that can log in as `teenva` and write to that folder. Password prompts also work if your `ssh`/`scp` allow them.

## macOS

```bash
cd /path/to/teenva-coder
chmod +x scripts/deploy/publish-macos.sh
export TEENVA_DEPLOY_HOST=192.168.29.137
./scripts/deploy/publish-macos.sh
```

Needs Node.js 24 (see `.nvmrc`), pnpm 10+, Xcode command-line tools, and Python 3.10+ for the DMG step.

Upload an already-built DMG without rebuilding:

```bash
TEENVA_SKIP_BUILD=1 TEENVA_DMG_PATH=./out/TeenvaCoder.dmg ./scripts/deploy/publish-macos.sh
```

## Windows

```powershell
cd C:\path\to\teenva-coder
$env:TEENVA_DEPLOY_HOST = "192.168.29.137"
.\scripts\deploy\publish-windows.ps1
```

Needs Node.js 24, pnpm, Visual Studio with the Desktop C++ workload, and OpenSSH Client (`scp` / `ssh`).

Upload an already-built installer without rebuilding:

```powershell
$env:TEENVA_SKIP_BUILD = "1"
$env:TEENVA_EXE_PATH = "C:\path\to\TeenvaCoder-setup.exe"
.\scripts\deploy\publish-windows.ps1
```
