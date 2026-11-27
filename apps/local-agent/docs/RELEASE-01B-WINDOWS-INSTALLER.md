# RELEASE-01B / RELEASE-01B-R1 — Windows x64 Per-User Installer & Automated Runtime Provisioning

**Engineering review, 2026-11-26 (hardened by RELEASE-01B-R1 atop `330ccb26b921ea0697e8cee17acb2b57e1567676`).** Branch `feature/release-01b-windows-installer-provisioning`, baseline `origin/main` `04f1f7535d4c1987e7fd8e5e1222bfe5ce649dda` (PR #65 merged).

> **Ownership note:** Executed by Gemini Neon under bounded, temporary owner-authorized native ownership exclusively for RELEASE-01B and RELEASE-01B-R1. GPT-6.2 Astra retains permanent ownership of `apps/local-agent/**`. Zero Protocol v1 wire contracts, zero cloud sync flags, and zero N01 protected artifacts were modified.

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
- **Transactional staging, recursive v3 ownership, durable journal, & shared lifecycle synchronization (`ownership.rs`, `journal.rs`, `lifecycle_lock.rs`, `transaction.rs`, `fs_safety.rs` — hardened in RELEASE-01B-R1):**
  - **P0-A Recursive Runtime Ownership (`ownership.rs`):** During verified extraction (`extract.rs`), streams Windows CNG SHA-256 for every extracted regular file and records a normalized recursive `version: 3` inventory (`directories`, `files` with `{ path, size, sha256 }`, `inventory_id`, `kind`, `pin`, `archive_sha256`) into `.sigmath-managed-runtime.json`. Every destructive operation (repair, replacement, backup deletion, recovery swap, explicit managed runtime uninstall) runs a full recursive ownership audit across all depths, rejecting unexpected top-level or deeply nested user files, unknown nested directories, modified owned files (preserved on uninstall; eligible for repair only with explicit `--recover` when zero unowned entries exist), fabricated/invalid markers, and nested symlinks/junctions/reparse points. Legacy `v1`/`v2` markers are handled conservatively: reusable if cryptographically valid, never silently migrated or destructively deleted. During safe directory removal (`fs_safety.rs`), `.sigmath-managed-runtime.json` is unlinked **last** so partial deletion failures (e.g., locked files) retain ownership evidence for subsequent recovery.
  - **P0-B Transaction Journal & Crash-Safe Recovery (`journal.rs`):** Every provisioning transaction writes a durable per-runtime `.sigmath-tx-journal.json` (atomic temp write + `File::sync_all()` + `MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)`) recording `schema_version`, random 8-hex `tx_id`, `kind`, `pin`, `archive_sha256`, `parent_dir`, `target_dir`, `download_dir`, exact `staging_dir_name` (`.st-<kind>-<tx_id>`), exact `backup_dir_name` (`.bk-<kind>-<tx_id>`), ownership inventory IDs (`staging_inventory_id`, `backup_inventory_id`), `cleanup_error`, and explicit `TxPhase` state machine: `download_started` → `archive_verified` → `extraction_started` → `staging_verified` → `backup_moved` → `promoted` → `backup_cleanup_pending` → `completed`. Directories matching `.st-*`, `.bk-*`, `.staging-*`, or `.backup-*` are **never** auto-deleted solely by prefix (`refused_unjournaled_remnant`). Cleanup failures are never swallowed — they transition the journal to `backup_cleanup_pending` with `cleanup_error` and return `RecoveryRequired` (`action: "cleanup_pending"`). *Durability note:* `FlushFileBuffers` + `MOVEFILE_WRITE_THROUGH` provides deterministic crash safety against process termination (`TerminateProcess`) and panics, and does **not** claim power-loss durability on storage devices with volatile write-back caching.
  - **P0-C Shared Windows Lifecycle Synchronization (`apps/local-agent/src/lifecycle_lock.rs` & `sigmath-setup.iss`):** Coordinates Host Manager, `notebook-local-agent.exe`, `sigmath-python-host.exe`, `sigmath-runtime-provisioner.exe`, and Inno Setup (`Sigmath-Setup.exe` / `unins000.exe`) via non-inheritable OS-native `LockFileEx(..., LOCKFILE_FAIL_IMMEDIATELY)` locks under `%LOCALAPPDATA%\Sigmath\locks\` keyed by canonicalized Windows path (`GetFullPathNameW` + `canonicalize` + `GetLongPathNameW`, stripped `\\?\`, lowercased) using overflow-free dual-32-bit FNV-1a/SDBM (replicated bit-for-bit in `sigmath-setup.iss`, live-verified 1:1). Strict acquisition ordering (`AppLock` → `RuntimeLock`, dropped in exact reverse) prevents deadlocks:
    - Host Manager (idle): `AppLock(Shared)` (allows concurrent Runtime Provisioner, blocks Setup/Uninstall)
    - Active Host (Manager + Child): `AppLock(Shared)` → `RuntimeLock(Shared)` (blocks Provisioner & Setup/Uninstall)
    - Runtime Provisioner (mutation/uninstall): `AppLock(Shared)` → `RuntimeLock(Exclusive)` (blocks Hosts, concurrent Provisioners, and Setup/Uninstall)
    - Installer / Uninstaller: `AppLock(Exclusive)` → `RuntimeLock(Exclusive)` (blocks all Hosts, Host Manager, and Provisioners)
    On abrupt process termination (`TerminateProcess`), the Windows NT kernel immediately releases handles/locks. Read-only Toolhelp process inspection remains as a secondary defensive check (never primary mutual exclusion; never kills processes).
  - **P1-A Pre-Install Ownership, Upgrade/Downgrade & Build-Bound Integrity (`sigmath-setup.iss`, `build.rs`, `manifest.rs`, `stage-windows-release.mjs`, `build-windows-installer.mjs`):**
    - `ValidateInstallDestination` runs in `PrepareToInstall` before copying any file: rejects drive roots, UNC/non-fixed drives, Windows system dirs, `%LOCALAPPDATA%\Sigmath`, ancestor/target/managed reparse points, and non-empty unmanaged directories (preserving unrelated user files and conflicting unmanaged files). Allows fresh/empty targets or verified managed Sigmath installations (preserving safe repair/repeat install and unrelated user files). Checks HKCU `DisplayVersion` and refuses accidental silent downgrades (`IsDowngradeVersion`) while permitting same-version repair and newer-version upgrades.
    - `stage-windows-release.mjs` builds `notebook-web`, `sigmath-host-manager.exe`, `notebook-local-agent.exe`, and `sigmath-python-host.exe` first, emits `expected-sibling-payload.json` (87 sibling artifacts, excluding `sigmath-runtime-provisioner.exe` itself to avoid self-referential hashing), and compiles `sigmath-runtime-provisioner.exe` with `SIGMATH_EXPECTED_PAYLOAD_MANIFEST` embedded via `build.rs`. `verify_installed_app_bundle` enforces mandatory artifact completeness, rejects duplicate/case-aliased/unsafe paths, and cross-checks all 87 siblings against the compile-time embedded table (explicitly labeled as build-bound corruption detection, **not** Authenticode publisher signing). `--allow-prebuilt` is disabled in `build-windows-installer.mjs` so final installer builds always reflect fresh source commit provenance.
  - Enforces **Lean Windows `MAX_PATH` preflight** (`target_len + 1 + 96 <= 248`) and **free disk space preflight** (`GetDiskFreeSpaceExW`) before downloading a single byte, without modifying global Windows long-path policy.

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

### Verified Final Artifact Sizes & SHA-256 Identities (`RELEASE-01B-R1`, `x86_64-pc-windows-msvc`, 88 packaged artifacts, `build_bound_siblings_verified=true`)

| Artifact | Size (bytes) | SHA-256 |
|---|---:|---|
| **`Sigmath-Setup.exe`** (Inno Setup `6.7.3`, unsigned prototype) | `4,705,282` | `110777865639ccdce29f43bdb08171e8e89d813096408dbcffd870e66c2b3632` |
| `sigmath-host-manager.exe` | `290,304` | `2353cf9132dd57eb9e5cf197f2ffc89b3aa56f8949a8e0db5b42c71ac8984f54` |
| `sigmath-runtime-provisioner.exe` (release, build-bound siblings, no `test-local-http`) | `1,321,472` | `05c89e74ba538bdec984daab698ad43d982974dca07810fb783e217f3e28ae1b` |
| `notebook-local-agent.exe` | `1,360,896` | `2f08add211146419936971738920bd8ebe0584e755506dd52132fbcbc9747ae4` |
| `sigmath-python-host.exe` (`execution-transport,release-layout`) | `1,796,096` | `14020c624f86c987d84a13369332deb74f050a5d567da358c46424efe1a77595` |
| `notebook-web/manifest.json` (80 assets, `3,129,057` B) | `11,251` | `c6e70cb6796df51fb3f77241ad61fe08bee62b24db1715d743b2ca6b34d444ea` |
| `release-manifest.json` (88 artifacts) | — | `fe6ec8f3d34a9805becfb5c9eac1f47f59efa9338dc6006b458c09cf3d60106b` |

*(Historical RELEASE-01B pre-hardening build at `330ccb2`: `Sigmath-Setup.exe` `4,642,926` B, SHA-256 `4e6492b269ce5d8de2150ee6ba2b1d1a89fde0ef1d46540cf0c21a4e4040c04e`.)*

---

## 6. Authenticode Signing Path & Current Status

- **Current status:** `unsigned-prototype` (`Get-AuthenticodeSignature` status: `NotSigned`). No trusted code-signing certificate is provisioned on this build workstation; no self-signed or fake publisher trust was created.
- **Public distribution implication:** On standard Windows 10/11 machines, downloading and running an unsigned `Sigmath-Setup.exe` from the internet will trigger Microsoft Defender SmartScreen ("Windows protected your PC"). Sigmath documentation must **never** instruct users to disable SmartScreen or Defender; public internet distribution requires signing with a trusted organization/EV Authenticode certificate (or Azure Trusted Signing).
- **Documented signing path (when authorized credentials exist):**
  1. Sign all four native PE binaries (`sigmath-host-manager.exe`, `sigmath-runtime-provisioner.exe`, `notebook-local-agent.exe`, `sigmath-python-host.exe`) before running `stage-windows-release.mjs` (or via Inno Setup `/Ssigmath=...` with `SignTool` configured), using Windows SDK `signtool.exe` (`10.0.26100.0`) with SHA-256 digest (`/fd sha256`) and RFC 3161 timestamp (`/tr <timestamp_url> /td sha256`).
  2. Sign the generated uninstaller (`SignedUninstaller=yes` in `sigmath-setup.iss`) and final `Sigmath-Setup.exe`.
  3. Verify `signtool.exe verify /pa /v Sigmath-Setup.exe` and `Get-AuthenticodeSignature` status `Valid` before publishing.

---

## 7. Verification Summary & Clean-Machine Honesty (`RELEASE-01B-R1`)

### Environment Provenance & Unverified Gates
- **Clean disposable Windows VM:** **UNVERIFIED.** No Windows Sandbox (`WindowsSandbox.exe` absent), Hyper-V guest VM, VirtualBox, VMware, or QEMU image exists on this host, and virtualization infrastructure was not installed without separate owner approval.
- **Host-NIC / machine-level offline execution:** **UNVERIFIED** (offline test enforced browser external network abort + proxy isolation on host, loopback allowed; NIC was not disconnected and Windows Firewall was not modified).
- **Authenticode signing:** **UNVERIFIED / PENDING** (`NotSigned` prototype; requires authorized signing credentials before public distribution).
- **Safe Acceptance Harness Isolation (`P0-D`, `live-installer-acceptance.test.mjs` `6/6 PASS`):** `--work-root` is treated strictly as a parent directory (creating a uniquely named child + `.sigmath-acceptance-run-marker.json`), refusing existing real Sigmath HKCU uninstall entries, shortcuts, unsafe roots/junctions, or mismatched markers, preserving caller-supplied parent contents (`FINAL_PARENT_SENTINEL=must-survive-final-acceptance`), and surfacing partial cleanup errors explicitly. Note: redirected `LOCALAPPDATA` + stripped `PATH` on a developer workstation is **not** full Windows user-account isolation because HKCU uninstall and shell shortcuts touch the current user shell during active execution (verified clean before start and after exit).

### Categorized Verification Evidence
- **Live GUI + Real Upstream HTTPS + Installer Ownership + Preservation Acceptance (`live-installer-acceptance.mjs` against `Sigmath-Setup.exe` `11077786...`, `13/13` check groups PASS):**
  - `R1-CONFLICT` (`installer-ownership`): Refused non-empty unmanaged destination (`exit 7`) preserving `user-important-file.txt` and conflicting fake `sigmath-host-manager.exe`.
  - `S01-CANCEL` (`gui-live`): Interactive wizard captured & cancelled cleanly (`exit 2`), zero files created.
  - `S01-02` & `S03` (`installer-ownership`): Per-user install + **88/88 build-bound sibling SHA-256 verification** (`build_bound_siblings=true`) + Start Menu/Desktop shortcuts + HKCU uninstall + zero PATH/autostart.
  - `S04-05-LOCK-GUI` (`gui-live`): Diagnostic mode (KaTeX + 2D Plot, zero runtimes), **exact 1:1 Inno Setup Pascal Script / Rust lock-key parity** (`app-43527db1746dad93.lock`, `runtime-ce2cf1c6100936f2.lock`), **real Provisioner GUI host-busy refusal** (shared `RuntimeLock`), Setup/Uninstall active-process refusal without killing manager, and custom IndexedDB preservation notebook created (`SIGMATH-R1-PRESERVE-005ea0136dc8-CONTENT-VERIFIED`).
  - `S06-GUI-CANCEL-RETRY` (`gui-live+real-https`): Real Provisioner GUI independent Lean selection -> `Downloading` -> Win32 `Cancel` -> `Cancelled` -> independent Python retry over **fresh upstream HTTPS** (`43.9 s`, `Not installed -> Downloading -> Extracting -> Ready`, 3,313 files).
  - `S07-CLI-HTTPS` (`cli-live+real-https`): Installed provisioner CLI **fresh upstream HTTPS** download of Lean `4.35.0` (`622 MB` `.tar.zst` -> `17,934` files -> `23/23` hashes + v3 recursive ownership inventory in `698 s`).
  - `S08-13` & `S14` (`cli-live`): Cryptographic `Ready` (`owned_v3`), zero-network reuse (`169 ms`), unmanaged destination refusal.
  - `S16-21` (`gui-live+browser-offline-isolation`): Browser network isolated, pre-repair custom notebook cell content verified, Win32 pairing + native `Decline`, real CPython (`[1, 4, 9, 16]`) & Lean `4.35.0` (`Accepted by Lean`).
  - `S22-REPAIR-CONTENT` (`installer-ownership+gui-live`): Tampered `THIRD-PARTY-NOTICES.txt` caught pre-repair, repaired (`88/88` build-bound), preserved `user-custom-note.txt`, and **reopened custom notebook confirming exact cell content after repair**.
  - `S23-REINSTALL-VERIFY` (`uninstall-reinstall-preservation`): Uninstall removed owned app/shortcuts/HKCU key while preserving `user-custom-note.txt`, runtimes, and IndexedDB; Setup refused reinstalling into dirty leftover user-file dir; fresh reinstall **reopened original custom notebook verifying exact cell content after uninstall+reinstall** AND **executed preserved CPython + preserved Lean 4.35.0 with zero re-download**.
  - `S24-FINAL-HYGIENE` (`installer-ownership`): Final clean uninstall, `0` leftover processes, HKCU key absent, shortcuts absent, port `5173` free, caller parent sentinel preserved.
- **Native Rust Unit, Real-Termination Crash, Multi-Process Concurrency & Regression Gates:**
  - `runtime-provisioner`: **10/10 PASS** (all 9 P0-A recursive ownership cases; P0-B unjournaled prefix refusal + locked backup `cleanup_pending` + **4 real child-process `TerminateProcess` crash recovery tests**; **7 real multi-process `LockFileEx` concurrency tests** + canonical path-alias equivalence; P1-A build-bound sibling tampering, missing mandatory artifact, and duplicate/unsafe manifest path rejection).
  - `host-manager` **12/12**, `python-exec` **7/7** + `release-layout` **6/6**, `execution-host` **27+2** (both profiles), `stage-windows-release.test.mjs` **7/7**, `live-installer-acceptance.test.mjs` **6/6**, UI Lab **9 mappings / 25 files / 16/16**, N01 **14/14 + 9/9**, Web Vitest **32/32 (279/279)**, Playwright mocked E2E **106/106**, enhanced relocated live acceptance (`live-release-acceptance.mjs` on NVMe `F:`) **22/22 PASS**.

## RELEASE-01B-R2 recovery and installation ownership

The retained prototype was built from the working tree based on 38bf230a1199202d13ba7bcd90bdb0e9a20a5364. The engineering checkpoint is 3119b519229c9e89810082dfaeb109ee52c8773d. The installer manifest records the base revision and dirty build flag. The 4,706,319-byte installer has SHA-256 a7adaad4344431e300ce377934aa541c432dfa3626e16b48528a991157d43357. The provisioner embeds 87 sibling hashes. The staged bundle verifies 88 payload entries. This identifies an unsigned internal candidate.

Recovery derives managed paths from the runtime pin, root and transaction ID. Journal validation checks their exact recorded representations, archive digest, phase and inventory identities before admitting recovery. StagingVerified records intent before either rename. With a missing target and an identified backup, explicit recovery carries the original generation back to its target before retiring the journal. Interruption during that restoration leaves its inventory available to identify the restored target. A promoted target must pass the recorded staging inventory, file integrity and runtime checks before backup cleanup. Partial cleanup resumes against the remaining owned files. A corrupted target, inconsistent topology, unrelated content, failed rollback or unverifiable identity requires inspection with the recoverable data preserved. R1 journals with independent carried-backup names can require manual recovery. TerminateProcess tests cover process interruption. Power-loss behavior depends on the filesystem and storage device.

Under the existing AppLock then RuntimeLock, Setup checks the precise build-time inventory and a per-user installation receipt binding the canonical location and file identities. Repair accepts in-place content damage to an identified payload file. A replaced file, incomplete inventory, mismatched manifest, extra hard link or reparse point on a managed path can require manual recovery. R1 installations without this receipt need inspection and a clean installation path. Preserve user files before removing a legacy installation. The receipt belongs to the trusted-machine model. A same-user adversary can modify local state.

**Resource policy correction.** The enforced Lean profile permits 512 MiB of job memory, five seconds of aggregate user CPU and ten seconds of wall time. Python permits 128 MiB, two seconds of user CPU and five seconds of wall time. Both permit three active processes and 65,536 bytes per output stream. The five-second Lean wall deadline quoted in the earlier handoff was inaccurate.

## RELEASE-01C-NATIVE preview

The Windows tools share the approved Sigmath icon and terracotta wordmark color. Host Manager groups service state, local modes, consent, runtime observations and diagnostics. Provisioner displays archive download size and free-space requirements separately for each runtime. Recovery remains an explicit selection. The installer welcome screen explains per-user setup and optional runtime downloads.

Actual Windows 100% client-area captures: [Diagnostic](release-01c/sigmath-host-manager.png), [Experimental](release-01c/experimental.png), [Runtime Provisioner](release-01c/sigmath-runtime-provisioner.png). LOG-119 records scope and verification. Validate the wizard and higher DPI layouts in the final candidate built from reviewed, committed sources after merge.

Final native visual review used the embedded approved favicon artwork in both headers, the PLATFORM-01 stone and terracotta palette, Georgia for the wordmark, Tahoma for interface text and Consolas for technical text. The screenshots above are actual 96-DPI desktop captures from the final GUI builds. LOG-119 records keyboard, redraw-resource and regression evidence. Higher DPI and installer wizard appearance still require visual inspection.
