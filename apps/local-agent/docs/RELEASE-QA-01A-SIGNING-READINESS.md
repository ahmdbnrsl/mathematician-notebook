# Windows distribution readiness · 2026-11-28

**Hold the public candidate.** The initially clean investigation branch and local `origin/main` resolve to `1b3e82f3401acbea7dcb433447717f7986bf5869`. Its history includes native R2 (`b8c142e`), corrected installed acceptance (`3cbe0a8`), PLATFORM-01 (`69f4b4b`), final native artwork (`cd14477`) and PLATFORM-02A eligibility (`91fea7a`). ASTRA-0009 and NEON-0020 agree on a fresh integrated build. No candidate was built or signed.

## Local evidence

| Check | Observation and implication |
|---|---|
| Signing | Windows SDK x64 SignTool 10.0.26100.0 is installed. Its local help supports SHA-256 file digests, RFC 3161 timestamps and key-provider selection. Read-only enumeration in the actual Windows account found zero currently valid code-signing candidates with associated keys in both CurrentUser/My and LocalMachine/My. No usable publisher/provider binding or accessible remote signing service was established. No key operations, timestamp requests or trust changes occurred. An owner-approved TSA, timestamp chain, signer chain and provider access still need verification. |
| Clean machine | Windows 11 Pro 25H2 x64, build 26200.10075. Actual-user Hyper-V inventory was permission-denied. No clean disposable guest or snapshot was verified. Machine-level offline QA remains open. |
| Candidate build | Node 22.14.0, pnpm 12.16.1, Rust/Cargo 1.99.1 MSVC x64, VS C++ toolset installation reported by vswhere, local Vite and TypeScript entry points present. Locked offline Cargo metadata resolved for the Windows release selections across all four crates. Unfiltered cross-target metadata for agent and transport lacked errno 0.3.14. No fresh compilation was attempted. |
| Compiler and caches | ISCC present under the build script's pinned B-drive location, adjacent Inno uninstaller reports 6.7.3. The cached compiler installer is 10,592,232 bytes with SHA-256 `9c73c3bae7ed48d44112a0f48e66742c00090bdb5bef71d9d3c056c66e97b732`. Cached CPython 3.13.18+20261026 is 22,023,022 bytes, SHA-256 `7369f7a35f261222a6ac8b3a87c1c88eeebee8af945d85346202591a64038dd3`. Lean 4.35.0 is 622,724,192 bytes, SHA-256 `893fde3f52b48c647e3edcf33844cbb61f8ef70fcd88e0536bfc83f29844081e`. Both archives matched the provisioning manifest by fresh local reads. Final fresh-HTTPS acceptance remains separate. |
| Storage and conflicts | Sampled free space B 601.4 GiB, F 155.3 GiB, C 4.2 GiB. Short paths B:\smqa01 and F:\smqa01 were absent. Before building, place fresh output, Cargo target and temporary compiler storage on a spacious volume and recheck per-user runtime space. The real user's R2 uninstall key, default app and runtime directories, Start Menu group and Desktop shortcut were absent. Sandbox HKCU showed a registration. Repeat the harness admission checks in the actual test account immediately before acceptance. |
| Platform origin | Build process had no VITE_SIGMATH_PLATFORM_ORIGIN. Confirm owner-approved exact HTTPS product origin before bundling online help, or explicitly choose offline-only help. Keep credentials out of the bundle. Public site origin, allowed distribution host, signed metadata, clean-VM evidence and publication approval are separate operator inputs under the public release runbook. |

## Smallest signing integration after owner selection

1. Keep the existing unsigned preview command. Add a distinct signed-candidate mode requiring a clean reviewed commit, isolated fresh build outputs, explicit publisher/provider and approved timestamp policy. Fail closed on unavailable signing, warnings or identity mismatches. Reject prebuilt inputs. Never sign reusable Cargo cache binaries in place.
2. In `stage-windows-release.mjs`, build/package the web assets and three release-profile siblings, then copy the exact manager, local agent and Python host into fresh candidate storage. Sign and verify those copies. Pass their paths into both `buildExpectedSiblingPayloadManifest` (currently hard-coded Cargo paths) and final staging. Bind the same final web and auxiliary bytes. Compile the provisioner with `SIGMATH_EXPECTED_PAYLOAD_MANIFEST`; its build script tracks the file. Sign and verify the provisioner separately to avoid a self-hash.
3. Generate the bundle inventory from final bytes. Derive its signing label from verification of all four files. The current label is hard-coded unsigned. Verify staged signatures, complete inventory, production profiles, PE architecture and the provisioner's embedded sibling identities **before ISCC**. Keep path, reparse, lifecycle, ownership and runtime-pin checks.
4. In `build-windows-installer.mjs`, retain the verified inventory and bundle manifest digest passed into ISCC. Select reviewed version/publisher/description for signed builds in `sigmath-setup.iss`; current resources advertise an unsigned prototype. Confirm owner policy for the generated uninstaller before compilation. Coordinate the harness's exact preview-version assertions if changing the release version. Sign Setup before sampling its length/hash or emitting its external manifest. Independently require the expected publisher, valid trust and trusted timestamp for every final PE. The current Setup-only status inspection permits unknown/unsigned preview output and does not establish those properties.
5. Bind the signed Setup identity and signed bundle manifest digest to the reviewed commit. A changed sibling requires regenerating the embedded inventory and rebuilding/signing dependents. Any changed final bytes invalidate affected hashes and acceptance evidence. Require installed S01–S24, clean Windows x64 VM with machine-level offline checks, hosted-byte re-verification and separate owner publication approval on the same candidate. Keep public eligibility closed until all gates pass.

## Proposed commands and decisions

Owner selects publisher, approved non-exporting provider and TSA, signed product version, uninstaller policy, platform origin and disposable VM. Actual signing requires separate authorization. Provider-specific signing arguments remain open until that selection. Proposed CLI below requires implementation; today's script rejects the signed-candidate switch.

```powershell
git status --porcelain
git rev-parse HEAD
node --test apps/local-agent/scripts/stage-windows-release.test.mjs apps/web/scripts/live-installer-acceptance.test.mjs
# After signed-mode implementation, ordering/refusal tests and separate signature authorization
node apps/local-agent/scripts/build-windows-installer.mjs --signed-candidate --out F:\smqa01
# For each final staged executable and Setup, using the selected SDK SignTool
& $signtool verify /pa /all /tw /v $file
Get-AuthenticodeSignature -LiteralPath $file
Get-FileHash -Algorithm SHA256 -LiteralPath $file
(Get-Item -LiteralPath $file).Length
# On an approved disposable test account, after independent signature/manifest verification
$env:SIGMATH_LIVE_INSTALLER_ACCEPTANCE='1'
node apps/web/scripts/live-installer-acceptance.mjs --setup F:\smqa01\installer\Sigmath-Setup.exe --installer-manifest F:\smqa01\installer\installer-release-manifest.json --installer-contract r2 --work-root B:\smqa01 --screenshots-dir B:\smqa01-shots
```

Test refusal for a dirty baseline, signing failure, wrong publisher, missing timestamp, sibling modification after binding, or Setup modification after manifest creation. Treat SignTool warnings as failures. Independent verification must compare signature and timestamp evidence with the approved policy. The installed harness explicitly leaves Authenticode and clean-VM/offline gates to separate verification.

Trusted-input checks at entry and close: `node apps/local-agent/scripts/check-trusted-inputs.mjs` and `node --test apps/local-agent/scripts/check-trusted-inputs.test.mjs`. Each verified 14/14 identities and passed 9/9 verifier tests. No N01 execution.
