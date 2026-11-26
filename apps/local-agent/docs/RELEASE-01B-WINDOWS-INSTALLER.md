# RELEASE-01B — Windows x64 Per-User Installer & Automated Runtime Provisioning

**Engineering review, 2026-11-26.** Branch `feature/release-01b-windows-installer-provisioning`, baseline `origin/main` `04f1f7535d4c1987e7fd8e5e1222bfe5ce649dda` (PR #65 merged).

> **Ownership note:** Executed by Gemini Neon under bounded, temporary owner-authorized native ownership exclusively for RELEASE-01B. GPT-6.2 Astra retains permanent ownership of `apps/local-agent/**`. Zero Protocol v1 wire contracts, zero cloud sync flags, and zero N01 protected artifacts were modified.

---

## 1. Installer Technology, Licensing, and Distribution Layout

| Property | Selected Value |
|---|---|
| Installer compiler | **Inno Setup `6.7.3`** (`JRSoftware.InnoSetup`) |
| Upstream provenance | `https://github.com/jrsoftware/issrc/releases/download/is-6_7_3/innosetup-6.7.3.exe` (`10,592,232` B) |
| Pinned compiler installer SHA-256 | `9c73c3bae7ed48d44112a0f48e66742c00090bdb5bef71d9d3c056c66e97b732` (matches GitHub Release API digest and Winget manifest) |
| License | **Inno Setup License** (permissive BSD-like license; notice included in `THIRD-PARTY-NOTICES.txt`) |
| Product version (truthful prototype) | `0.1.0-preview.1` (`VersionInfoVersion=0.1.0.0`, Display Name `Sigmath Notebook 0.1.0-preview.1 (Prototype)`) |
| Install scope | Per-user non-admin (`PrivilegesRequired=lowest`, `ArchitecturesAllowed=x64compatible`, `ArchitecturesInstallIn64BitMode=x64compatible`) |
| Signing status | **Unsigned prototype** (`Authenticode: NotSigned`; see Section 6) |

### Filesystem Layout & Ownership Separation

```text
%LOCALAPPDATA%\Programs\Sigmath\                  (Installer-owned application payload — ~6.5 MiB unpacked)
  sigmath-host-manager.exe                        (Win32 GUI launcher, native pairing consent, bounded Setup Runtimes action)
  sigmath-runtime-provisioner.exe                 (Standalone native Rust GUI/CLI runtime provisioner)
  notebook-local-agent.exe                        (Diagnostic-only loopback host)
  sigmath-python-host.exe                         (Experimental execution host, compiled with `--features execution-transport,release-layout`)
  notebook-web\                                   (manifest.json + 80 verified web/KaTeX/font/brand assets)
  runtime-provisioning-manifest.json              (Auditable copy of pinned runtime download & extraction contract)
  release-manifest.json                           (Artifact inventory, SHA-256 hashes, target, git commit/cleanliness)
  THIRD-PARTY-NOTICES.txt                         (CPython, python-build-standalone, Lean 4, Rust, Web/Font, Inno Setup notices)
  sigmath.ico                                     (Sigmath brand icon for shortcuts and Add/Remove Programs)
  unins000.exe / unins000.dat                     (Inno Setup per-user uninstaller)

%LOCALAPPDATA%\Sigmath\runtimes\                  (Provisioner-managed runtimes — PRESERVED by default on uninstall)
  python\cpython-3.13.18-windows-x86_64-none\     (CPython 3.13.18+20261026 + BUILD + .sigmath-managed-runtime.json)
  lean\leanprover--lean4---v4.35.0\               (Lean 4.35.0 core toolchain + .sigmath-managed-runtime.json)

%LOCALAPPDATA%\Sigmath\work\                      (Private per-request execution & temporary download staging, SDDL owner+SYSTEM)

Browser Profile IndexedDB (`research-notebooks`)  (Browser-owned user notebook data — NEVER touched by installer/uninstaller)
```

Strict exclusions enforced in `stage-windows-release.mjs` and `sigmath-setup.iss`:
- Zero Git, Cargo, Rust toolchains, Node.js, pnpm, developer checkout files, N01 artifacts, credentials, or embedded Python/Lean archives inside `Sigmath-Setup.exe`.
- Zero global `PATH` changes, system services, Windows Firewall modifications, or automatic startup entries.
- Start Menu shortcuts (`Sigmath Notebook`, `Sigmath Runtime Provisioner`) + optional Desktop shortcut (`desktopicon` task, unchecked by default) + HKCU Uninstall entry `{A3F6E9C4-4D2B-4F8A-9B1E-8C2D6E7F01B0}_is1`.

---

## 2. Verified Pinned Runtime Download Provenance (`runtime-provisioning-manifest.json`)

N01-protected `apps/local-agent/lean-spike-manifest.json` and `apps/local-agent/python-spike-manifest.json` remain completely unmodified. A new separate `apps/local-agent/runtime-provisioning-manifest.json` is embedded at compile time into `sigmath-runtime-provisioner.exe` (cross-checked at load time against both embedded spike manifests).

### Python — CPython `3.13.18+20261026` (Windows x64, standard GIL)
- **URL:** `https://releases.astral.sh/github/python-build-standalone/releases/download/20261026/cpython-3.13.18%2B20261026-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`
- **Allowed HTTPS hosts:** `releases.astral.sh`, `github.com`, `release-assets.githubusercontent.com`, `objects.githubusercontent.com`
- **Archive size:** `22,023,022` bytes (~21.0 MiB); **Expanded:** `3,313` files, `62,630,534` bytes (~59.7 MiB), `0` symlinks/hardlinks/special entries
- **Archive SHA-256:** `7369f7a35f261222a6ac8b3a87c1c88eeebee8af945d85346202591a64038dd3`
- **Provenance:** Verified against both the official GitHub Release Asset API digest for `astral-sh/python-build-standalone` tag `20261026` AND upstream `SHA256SUMS` (`sha256:39af6e3d3c712476893409f714a3b9ab795a861a89ec1628cbc99b45d1271a73`), plus exact extracted `python.exe` and `python313.dll` SHA-256 match against `python-spike-manifest.json`. No detached GPG publisher signature is published on the release.
- **Extraction detail:** Top-level prefix `python/` is stripped. Because upstream `install_only_stripped` omits the `BUILD` marker file expected by `python_spike.rs`, the provisioner writes `BUILD` (`20261026\n`) inside the private staging folder **only after** both the downloaded archive SHA-256 and extracted `python.exe`/`python313.dll`/companion/PE x64 checks pass.

### Lean — Lean `4.35.0` Core Toolchain (`eb6cafb7290e8bd5f2937522d8d804f58f02bafc`, `x86_64-w64-windows-gnu`)
- **URL:** `https://github.com/leanprover/lean4/releases/download/v4.35.0/lean-4.35.0-windows.tar.zst` (302 redirects over HTTPS to `release-assets.githubusercontent.com`)
- **Allowed HTTPS hosts:** `github.com`, `release-assets.githubusercontent.com`, `objects.githubusercontent.com`
- **Archive size:** `622,724,192` bytes (~593.9 MiB); **Expanded:** `17,934` files (`18,566` tar entries), `3,420,225,093` bytes (~3.19 GiB), `0` symlinks/hardlinks/special entries
- **Archive SHA-256:** `893fde3f52b48c647e3edcf33844cbb61f8ef70fcd88e0536bfc83f29844081e`
- **Provenance (honest trust distinction):** Tag `v4.35.0` in `leanprover/lean4` resolves directly to git commit `eb6cafb7290e8bd5f2937522d8d804f58f02bafc`. The archive SHA-256 matches the official GitHub Release Asset API `digest` returned over TLS, and **23/23** extracted core runtime files match `lean-spike-manifest.json` byte-for-byte and SHA-256-for-SHA-256. However, upstream `leanprover/lean4` v4.35.0 does **not** publish a detached GPG or Sigstore signature; integrity relies on TLS-authenticated GitHub release metadata plus pinned embedded manifest verification, not independent publisher key signing.

---

## 3. Native Runtime Provisioner (`apps/local-agent/runtime-provisioner/`)

Built as a standalone Windows x64 Rust executable (`sigmath-runtime-provisioner.exe`) requiring zero developer tools (`Node.js`, `uv`, `Elan`, `Git`, `Rust`, or external `tar.exe`):
- **New pinned Rust dependencies (pure Rust, zero C build deps, locked in `runtime-provisioner/Cargo.lock`):**
  - `flate2 = "=1.1.11"` (`rust_backend` / `miniz_oxide`, `MIT OR Apache-2.0`)
  - `tar = "=0.4.46"` (`default-features = false`, `MIT OR Apache-2.0`)
  - `ruzstd = "=0.9.1"` (`MIT`)
  - Reuses existing `windows-sys = "=0.61.2"`, `serde = "=1.0.228"`, `serde_json = "=1.0.145"`, `getrandom = "=0.4.3"`.
- **Network & TLS (`download.rs`):** Native Windows **WinHTTP + Schannel TLS** (standard OS certificate validation, never disabled), automatic redirects disabled (`WINHTTP_OPTION_REDIRECT_POLICY_NEVER`), manual hop-by-hop redirect validation (max 5 hops, HTTPS-only, allowlisted hosts only, port 443 only, no userinfo/downgrades), explicit timeouts (15 s resolve/connect, 30 s send, 60 s receive), exact byte-size bounds, responsive `AtomicBool` cancellation, and streaming Windows CNG SHA-256 into a private `CREATE_NEW` file under `%LOCALAPPDATA%\Sigmath\work\prov-*` (owner+SYSTEM SDDL). Compile-time feature `test-local-http` is strictly excluded from release binaries (verified by `assertProductionBinaryProfile`).
- **Bounded extraction (`extract.rs`):** Never invokes `tar::Archive::unpack`. Validates every entry before writing: accepts only `Regular` and `Directory` entries (rejecting symlinks, hardlinks, FIFOs, device nodes, sparse entries), enforces UTF-8, required top-level prefix strip, zero leading slash/backslash/drive/NTFS ADS `:`/`..`/`.`/reserved DOS device names/trailing space or dot, case-insensitive duplicate & file/dir collision rejection, entry-count caps, and real-time decompressed byte caps (defeating decompression bombs and spoofed TAR headers).
- **Truthful status & consent (`manifest.rs`, `gui.rs`, `main.rs`):** Exact 9 user-facing phases (`Not installed`, `Downloading`, `Verifying`, `Extracting`, `Installing`, `Ready`, `Cancelled`, `Failed`, `Recovery required`). Never labels a runtime `Ready` solely from executable existence; always performs full cryptographic manifest + PE x64 verification. Requires explicit user consent (`Install / Repair Selected` in GUI or `--consent` in CLI) and never launches any Sigmath host.
- **Transactional staging, crash recovery & concurrency (`transaction.rs`, `fs_safety.rs`):**
  - Per-`LOCALAPPDATA` named Windows mutex (`Local\SigmathRuntimeProvisioner-<hash>`) prevents concurrent provisioning.
  - Read-only Toolhelp process inspection refuses runtime mutations while `sigmath-python-host.exe`, `notebook-local-agent.exe`, or a managed `python.exe`/`lean.exe` is active (never kills processes).
  - Enforces **Lean Windows `MAX_PATH` preflight** (`target_len + 1 + 96 <= 248`) and **free disk space preflight** (`GetDiskFreeSpaceExW`) before downloading a single byte, without modifying global Windows long-path policy.
  - Uses compact sibling staging directories (`.st-<kind>-<8hex>`) and backup directories (`.bk-<kind>-<8hex>`), atomic rename swap with rollback on promotion failure, and deterministic crash recovery:
    - Crash before swap (abandoned `.st-*`): original runtime untouched; `.st-*` safely cleaned on next run after non-reparse containment check.
    - Crash after backup rename before promote rename (`.bk-*` + `.st-*`, missing target): surfaced as `Recovery required`; explicit recovery restores verified `.bk-*` atomically or replaces transactionally.
    - Crash after promote rename before backup deletion (valid target + `.bk-*`): surfaced as `Recovery required`; explicit recovery verifies target and removes only verified `.bk-*`.
  - `.sigmath-managed-runtime.json` (v2) is bookkeeping only, never blanket deletion authority. Optional managed removal (`--uninstall-managed-runtimes --target python|lean|all --confirm`) validates strict managed inventory, zero reparse points, and zero unexpected user files before deleting only the owned runtime directory.

---

## 4. Native Manager Integration (`host-manager`)

- Added a bounded **`Setup Runtimes...`** button (`CTRL 108`) in `Local Runtime Overview` launching sibling `sigmath-runtime-provisioner.exe` with `bInheritHandles = 0` and non-reparse fixed-filename validation (`resolve_sibling_provisioner`).
- Disabled whenever `service.owns_child()` is true (preventing concurrent runtime changes while a host runs).
- Dynamically refreshes truthful `RuntimePresence` labels (`Disabled in diagnostic mode` / `Not found in LocalAppData` / `Present — validation pending`) via timer poll without altering Protocol v1, Diagnostic default, Experimental opt-in, nested Job Objects, or separate pairing/execution approvals.

---

## 5. Repeatable Build Instructions & Verified Final Artifacts

### Prerequisites (Build Machine Only — Not Required by End Users)
- Windows 10/11 x64, Rust `1.99.1`, Node.js `22.x`, pnpm (for `apps/web` build), and **Inno Setup `6.7.3`** (`innosetup-6.7.3.exe`, SHA-256 `9c73c3bae7ed48d44112a0f48e66742c00090bdb5bef71d9d3c056c66e97b732`, installable per-user via `/CURRENTUSER /DIR="B:\sigmath-tools\InnoSetup-6.7.3"`).

### Build Command
```powershell
node apps/local-agent/scripts/build-windows-installer.mjs --out "B:\sigmath-release-01b-out" --force-replace
```

> **Reproducibility note:** These instructions provide a **repeatable** packaging process with pinned compiler, Cargo lockfiles, and binary-profile verification (`SIGMATH_RELEASE_LAYOUT_VERIFIED_V1` required, `.elan`/`target/python-managed`/`SIGMATH_TEST_LOCAL_HTTP_BUILD_FORBIDDEN_IN_RELEASE` forbidden). Output installers are **not** claimed bit-for-bit reproducible because build timestamps and Inno Setup compression headers vary across runs.

### Verified Final Artifact Sizes & SHA-256 Identities (`x86_64-pc-windows-msvc`, 88 packaged artifacts)

| Artifact | Size (bytes) | SHA-256 |
|---|---:|---|
| **`Sigmath-Setup.exe`** (Inno Setup `6.7.3`, unsigned prototype) | `4,642,926` | `4e6492b269ce5d8de2150ee6ba2b1d1a89fde0ef1d46540cf0c21a4e4040c04e` |
| `sigmath-host-manager.exe` | `252,928` | `f89917be7b2b8cda44d5bd77d3d8f27724ca65b12274f0cb12fb2a965a05b205` |
| `sigmath-runtime-provisioner.exe` (release, no `test-local-http`) | `1,052,672` | `9ca456ab5efee84b4a80e069525c5353ff2effd902b4f971cef587560b772e99` |
| `notebook-local-agent.exe` | `1,326,592` | `be3db7e3f489ae83d1a72b0d4a65e08cfdfb312d37e4df0216f976d15c3e6893` |
| `sigmath-python-host.exe` (`execution-transport,release-layout`) | `1,769,984` | `445d9fe8f18806466e6f9259e991cf2d93e2ad3113766423a42602e0aef2af4d` |
| `notebook-web/manifest.json` (80 assets, `3,129,057` B) | `11,251` | `c6e70cb6796df51fb3f77241ad61fe08bee62b24db1715d743b2ca6b34d444ea` |
| `release-manifest.json` (88 artifacts) | — | `8e45e59a885b45fc79a00c8ef5dda765dfcdba0db69910f0d33ca7b880fe4b35` |

---

## 6. Authenticode Signing Path & Current Status

- **Current status:** `unsigned-prototype` (`Get-AuthenticodeSignature` status: `NotSigned`). No trusted code-signing certificate is provisioned on this build workstation; no self-signed or fake publisher trust was created.
- **Public distribution implication:** On standard Windows 10/11 machines, downloading and running an unsigned `Sigmath-Setup.exe` from the internet will trigger Microsoft Defender SmartScreen ("Windows protected your PC"). Sigmath documentation must **never** instruct users to disable SmartScreen or Defender; public internet distribution requires signing with a trusted organization/EV Authenticode certificate (or Azure Trusted Signing).
- **Documented signing path (when authorized credentials exist):**
  1. Sign all four native PE binaries (`sigmath-host-manager.exe`, `sigmath-runtime-provisioner.exe`, `notebook-local-agent.exe`, `sigmath-python-host.exe`) before running `stage-windows-release.mjs` (or via Inno Setup `/Ssigmath=...` with `SignTool` configured), using Windows SDK `signtool.exe` (`10.0.26100.0`) with SHA-256 digest (`/fd sha256`) and RFC 3161 timestamp (`/tr <timestamp_url> /td sha256`).
  2. Sign the generated uninstaller (`SignedUninstaller=yes` in `sigmath-setup.iss`) and final `Sigmath-Setup.exe`.
  3. Verify `signtool.exe verify /pa /v Sigmath-Setup.exe` and `Get-AuthenticodeSignature` status `Valid` before publishing.

---

## 7. Verification Summary & Clean-Machine Honesty

### Environment Provenance
- **Clean disposable Windows VM:** **UNVERIFIED.** No Windows Sandbox (`WindowsSandbox.exe` absent), Hyper-V guest VM, VirtualBox, VMware, or QEMU image exists on this host, and virtualization infrastructure was not installed without separate owner approval.
- **Isolated-profile / stripped-PATH developer-machine acceptance (`live-installer-acceptance.mjs`):** **13/13 check groups PASS** running the actual `Sigmath-Setup.exe` (`4e6492b2...`), `sigmath-runtime-provisioner.exe`, and `sigmath-host-manager.exe` with `PATH=C:\Windows\System32;C:\Windows` (zero Rust/Node/Git/uv/Elan on PATH), fresh `LOCALAPPDATA` on `B:\`, fresh persistent Chromium profile, real HTTPS downloads of both CPython `3.13.18+20261026` (`27.1 s`) and Lean `4.35.0` (`686 s`, 622 MB `.tar.zst` -> 17,934 files -> 23/23 verified), verified reuse (`177 ms`), genuine pairing, native Decline, offline four-cell execution (browser external network aborted + proxy-isolated host, loopback allowed), active-process blocking of repair/uninstall, tampered-file repair, safe uninstall preserving user files/runtimes/IndexedDB, and 0 leftover processes / free port 5173.
- **Fault-injection / negative safety scenarios (corrupted download, unsafe extraction paths/links/duplicates/bombs, mid-stream cancellation, crash between backup & promote, crash after promote before backup delete, concurrency mutex, Lean `MAX_PATH` preflight, verified managed runtime uninstall):** Verified deterministically via `cargo test` in `runtime-provisioner` (**8/8 PASS** using in-process WinHTTP loopback server and crafted archives; explicitly labeled as native unit/local-fixture fault injection).
- **Full regression gates:** `host-manager` **12/12**, `runtime-provisioner` **8/8**, `python-exec` **7/7** + `release-layout` **6/6**, `execution-host` **27+2** (both profiles), `notebook-local-agent` **25+2+24+18**, `stage-windows-release.test.mjs` **6/6**, UI Lab **9 mappings / 25 files / 16/16**, N01 **14/14 + 9/9**, Web Vitest **32/32 (279/279)**, Playwright mocked E2E **106/106**, enhanced relocated live acceptance **22/22 PASS**.
