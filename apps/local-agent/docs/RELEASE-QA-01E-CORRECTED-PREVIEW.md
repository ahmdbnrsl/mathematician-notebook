# Corrected Windows x64 internal preview · 2026-11-28

**Ready for RELEASE-QA-02 full installed acceptance.** Clean branch `feature/release-qa-01e-corrected-preview`, HEAD and origin/main `3c2192781d6701a12612b7a2737a6fa9ca394636`, includes the native hygiene and maintained reader merges. The fresh Inno 6.7.3 installer retains version 0.1.0-preview.1, offline help and the unsigned-preview disclosure.

| Artifact under F:\smqa01e | SHA-256 |
|---|---|
| installer/Sigmath-Setup.exe (4,706,740 bytes) | e829a18467875d7a5048ca724be43f8bdbdd2a90ad1e6d19fa6d25adb85033e1 |
| installer/installer-release-manifest.json | c5c62b50a1c78b3794c4a678cedc2829197dbe98ca604281a2c9081b56a6857d |
| staged/Sigmath/release-manifest.json (complete inventory) | fab58c01ecaa9f59a02d3c7fc6b42cb0b671cc162865e805b6032fcf0371fceb |

Windows and the external manifest report NotSigned. Manifest classification is unsigned-prototype. All 88 payload entries matched their source inputs and staged file sizes and hashes. The fresh provisioner verified the embedded sibling identities and all 88 artifacts before packaging and after installation. Inventory count matches QA-01B. All four executables passed production-profile and x64 PE guards, the merged scanner with canonical roots, and an independent case-insensitive scan for environment-derived checkout, profile, Cargo, rustup, target and temporary prefixes including available Windows short aliases, in UTF-8 and both UTF-16LE alignments. This result covers the specified literal prefixes.

## Commands and outcomes

Run from the clean worktree with Node 22.14.0, pnpm 12.16.1 and MSVC-target Rust 1.99.1. Both cached runtime archives matched the existing pins. Locked offline release builds reused dependency caches.

```powershell
node --test apps/local-agent/scripts/stage-windows-release.test.mjs apps/local-agent/scripts/release-hygiene.test.mjs
node --test apps/web/scripts/win32-control-reader.test.mjs apps/web/scripts/live-installer-acceptance.test.mjs
node apps/local-agent/scripts/build-windows-installer.mjs --out F:\smqa01e
$env:SIGMATH_LIVE_RELEASE_ACCEPTANCE='1'
node apps/web/scripts/live-release-acceptance.mjs --skip-build --screenshots-dir F:\smqa01e-relocated-shots
$env:SIGMATH_LIVE_INSTALLER_ACCEPTANCE='1'
node apps/web/scripts/live-installer-acceptance.mjs --setup F:\smqa01e\installer\Sigmath-Setup.exe --installer-manifest F:\smqa01e\installer\installer-release-manifest.json --installer-contract r2 --pre-provisioning-only --work-root F:\smqa01e-preprov-work --screenshots-dir F:\smqa01e-preprov-shots
```

Native regressions passed 12/12; reader and installer regressions passed 14/14 including the actual Windows GUI fixture. Zero skips. Maintained relocated acceptance passed 22/22, including diagnostic refusal, real pairing and per-run approval, Python sum 30, Lean acceptance (2,249 ms), cancellation, limits, restart, recursive cleanup, notebook persistence and tamper rejection. The temporary stage regenerated timestamped metadata. Its saved manifest SHA-256 is 0ae4c5be95cabedd0cf7a1ebfd40732fc70f133c3f7f66140a53ddc7b0d4cd66; all ordered payload entries matched the authoritative inventory exactly.

Maintained bounded installed acceptance passed 6/6. The captured welcome screen shows per-user setup, optional runtime downloads and unsigned disclosure. Checks verified conflict refusal, wizard cancellation, installed inventory, R2 receipt, both AppLocks and RuntimeLock, actual provisioner busy detail, and clean uninstall. No runtime downloads. Final work root had zero entries; harness confirmed clean shortcuts, absent uninstall registration and port 5173 free.

Evidence under F:\smqa01e-qa includes native.log, web.log, build.log, binding.json, relocated-release-manifest.json, relocated.log and installed.log. Screenshot directories are in the commands above. Final hashes were reread for both candidates and every staged payload. The original QA-01B three recorded identities matched at entry and close. The QA-01C stage and QA-01D screenshots were preserved. Initial/final free GiB: C 79.99/79.98, B 470.03/470.03, F 169.26/169.25. N01 verified 14/14 identities and passed 9/9 verifier tests at entry and close.

Reserve these exact bytes for QA-02. Fresh-HTTPS S01–S24, clean-VM and machine-level offline acceptance remain open. Public distribution also requires a separately verified signed candidate and owner authorization.
