# Full installed-product acceptance · 2026-11-28

Full maintained Windows installed-product acceptance passed against the exact QA-01E unsigned internal preview candidate. Recommend these bytes for owner-approved controlled internal demonstration.

Clean QA branch `feature/release-qa-02-full-installed-acceptance`, HEAD and origin/main `7a731d261758ccd04a619f49a19e748055c8a49c`. Relative to artifact commit `3c2192781d6701a12612b7a2737a6fa9ca394636`, only the QA-01E report and journal changed. Existing QA-01E relocated evidence applies.

| File under F:\smqa01e | SHA-256 before and after |
|---|---|
| installer/Sigmath-Setup.exe · Windows x64 preview 0.1.0-preview.1 · 4,706,740 bytes | e829a18467875d7a5048ca724be43f8bdbdd2a90ad1e6d19fa6d25adb85033e1 |
| installer/installer-release-manifest.json | c5c62b50a1c78b3794c4a678cedc2829197dbe98ca604281a2c9081b56a6857d |
| staged/Sigmath/release-manifest.json | fab58c01ecaa9f59a02d3c7fc6b42cb0b671cc162865e805b6032fcf0371fceb |

Independent reads verified both manifest bindings, all 88 payload sizes/hashes and Windows NotSigned matching unsigned-prototype/NotSigned metadata. The staged provisioner verified its embedded siblings. Both pinned upstream HTTPS HEAD requests returned 200. Real-user admission, process and exclusive loopback checks passed. Native staging and hygiene regressions passed 12/12; reader and installer regressions passed 14/14 including the Windows GUI fixture, zero skips. Trusted inputs and verifier tests passed 14/14 and 9/9 at entry and close.

```powershell
$env:SIGMATH_LIVE_INSTALLER_ACCEPTANCE='1'
node apps/web/scripts/live-installer-acceptance.mjs --setup F:\smqa01e\installer\Sigmath-Setup.exe --installer-manifest F:\smqa01e\installer\installer-release-manifest.json --installer-contract r2 --work-root F:\smqa02-work --screenshots-dir F:\smqa02-shots
```

Exit 0 on the single full run. Results use the maintained harness's 13 reported groups.

| Group | Observed pass |
|---|---|
| R1-CONFLICT | Refused unmanaged destination (exit 7), preserving both existing files. |
| S01-CANCEL | Captured actual wizard, cancelled with exit 2 and zero installed files. |
| S01-02 | Per-user install and 88 build-bound artifacts verified. |
| S03 | Installer/bundle binding, R2 receipt, shortcuts and uninstall registration verified; PATH and autostart checks passed. |
| S04-05-LOCK-GUI | Diagnostic host active; provisioner busy detail and Setup/uninstall refusal verified. Exact two AppLock identities and RuntimeLock matched. Custom notebook marker saved. |
| S06-GUI-CANCEL-RETRY | Independent Lean-only download entered Downloading then Cancelled. Python-only GUI retry progressed through download, extraction and verification to Ready in 45,755 ms using fresh pinned CPython 3.13.18+20261026. |
| S07-CLI-HTTPS | Installed CLI provisioned core Lean 4.35.0 via fresh HTTPS in 1,416 s; archive digest, 23 runtime hashes and recursive v3 inventory verified. |
| S08-13 | Both runtimes ready with owned_v3, both actions reused in 157 ms. No independent network capture during reuse. |
| S14 | Refused unmanaged runtime destination and preserved user file. |
| S16-21 | Browser offline scenario, experimental opt-in, pairing and four-cell demo. Native decline blocked execution; approved CPython returned [1, 4, 9, 16] and Lean accepted the proof. |
| S22-REPAIR-CONTENT | Detected tampered notices, repaired bundle, reverified 88 artifacts and preserved user file and reopened notebook marker. |
| S23-REINSTALL-VERIFY | Uninstall/reinstall preserved the custom IndexedDB notebook and verified runtimes. Actual Python and Lean succeeded again. |
| S24-FINAL-HYGIENE | Clean uninstall, zero remaining Sigmath processes, absent registration/shortcuts and free port 5173. |

Archive pins (bytes and SHA-256): CPython 22,023,022 / `7369f7a35f261222a6ac8b3a87c1c88eeebee8af945d85346202591a64038dd3`; Lean 622,724,192 / `893fde3f52b48c647e3edcf33844cbb61f8ef70fcd88e0536bfc83f29844081e`. Fresh provisioning used the disposable environment without cache injection.

Evidence: F:\smqa02-qa contains stdout.log, stderr.log, exit.txt, summary.json, native.log and web.log. Genuine wizard, busy/ready provisioner, experimental host and four-cell screenshots are under F:\smqa02-shots. Independent closing checks confirmed clean user environment, no conflicting processes, successful exclusive port bind and zero children under the retained work parent. Original QA-01B Setup and both manifests match their recorded identities. Initial/final free GiB: C 79.90/79.88, B 470.03/470.03, F 169.25/169.25.

Workstation isolation used redirected LocalAppData, stripped PATH and disposable browser storage. Clean Windows VM and machine-level offline verification remain open. Public distribution requires authorized signing, verification of the signed bytes, approved hosting and explicit publication approval.
