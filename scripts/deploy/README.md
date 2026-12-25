# Publish Teenva Coder installers

These scripts build Teenva Coder on the machine you run them on, then copy the installer to the Teenva server over SSH with a **password**. The login page at `https://ai.teenvaai.in/auth` reads `/ai-storage/downloads/teenva-coder` and turns each OS button on when a matching file is present.

| Script | Run on | Produces |
| --- | --- | --- |
| `publish-macos.sh` | macOS | `TeenvaCoder-macos-{arch}-{version}.dmg` |
| `publish-windows.ps1` | Windows | `TeenvaCoder-windows-{arch}-{version}.exe` |
| `publish-ubuntu.sh` | Ubuntu/Linux | `TeenvaCoder-ubuntu-{arch}-{version}.deb` |

## SSH login

Copy the example env file once, then fill in the password:

```bash
cp scripts/deploy/.env.example scripts/deploy/.env
```

`scripts/deploy/.env` is gitignored. It holds the download-server SSH host, username, and password.

When you run a publish script it asks for:

1. SSH username
2. Server IP or host
3. SSH password (hidden)

Press Enter on any prompt to use the matching value from `.env`. A typed value overrides `.env` for that run.

No SSH key is used. Login is password-only.

## macOS

```bash
cd /path/to/teenva-coder
chmod +x scripts/deploy/publish-macos.sh
./scripts/deploy/publish-macos.sh
```

Needs Node.js 24 (see `.nvmrc`), pnpm, Xcode command-line tools, and Python 3.10+ for the DMG step.

Optional: install `sshpass` so the password helper is simpler:

```bash
brew install hudochenkov/sshpass/sshpass
```

## Windows

```powershell
cd C:\path\to\teenva-coder
.\scripts\deploy\publish-windows.ps1
```

Needs Node.js 24, pnpm, Visual Studio with the Desktop C++ workload, and OpenSSH Client (`scp` / `ssh`).

## Ubuntu

```bash
cd /path/to/teenva-coder
chmod +x scripts/deploy/publish-ubuntu.sh
./scripts/deploy/publish-ubuntu.sh
```

Needs Node.js 24, pnpm, `fakeroot`, and `dpkg-deb`. When the host is `127.0.0.1` or `localhost`, the script copies the `.deb` into `/ai-storage/downloads/teenva-coder` with no SSH. That is the usual path when you build on this Teenva server.

Optional: `sudo apt install sshpass` when uploading to a remote host.

## Optional overrides

Values already exported in the shell are used when the matching prompt is left blank, and they take precedence over `.env`:

```bash
export TEENVA_DEPLOY_USER=teenva
export TEENVA_DEPLOY_HOST=192.168.29.137
export TEENVA_DEPLOY_PASSWORD='your-password'
```

Other options: `TEENVA_DEPLOY_PORT` (default `22`), `TEENVA_DEPLOY_DIR` (default `/ai-storage/downloads/teenva-coder`), `TEENVA_SKIP_BUILD=1` with `TEENVA_DMG_PATH` / `TEENVA_EXE_PATH` / `TEENVA_DEB_PATH` to upload an existing installer without rebuilding.
