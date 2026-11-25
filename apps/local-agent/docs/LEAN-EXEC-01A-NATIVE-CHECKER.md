# LEAN-EXEC-01A · Windows native Lean checker

Engineering review, 2026-11-25. Branch `feature/lean-exec-01a-native-checker`, baseline `a450144fb1e0c6eac4341f163a23b7ebd885d5f3`. The release host accepted an authenticated request from a disposable Chromium page on `http://127.0.0.1:5173`. Test automation clicked the real native Run control after matching the test-owned host PID, request ID and allowlisted source digest. Managed Lean accepted the following exact UTF-8 source with exit 0 and empty streams. Duration including review and settlement was 1,251 ms. Cleanup and pipe closure were confirmed.

```lean
theorem modus_ponens (P Q : Prop)
    (h₁ : P → Q) (h₂ : P) : Q := by
  exact h₁ h₂
```

## Launch and verify

Run from the product worktree root using the existing Windows x64 Elan installation and packaged notebook bundle. Use a native console for the interactive host.

```powershell
cargo build --manifest-path apps/local-agent/execution-host/Cargo.toml --features execution-transport --release --locked --offline --target-dir apps/local-agent/target/transport
# First setup only, when the sibling notebook-web bundle is absent
Copy-Item -LiteralPath apps/local-agent/target/release/notebook-web -Destination apps/local-agent/target/transport/release/notebook-web -Recurse
& .\apps\local-agent\target\transport\release\sigmath-python-host.exe --notebook-host
```

The historical executable name remains compatible with the Python harness. The ordinary notebook host rejects the execution routes. For release QA, stop your own interactive host, coordinate exclusive use of 5173, then run `node apps/local-agent/scripts/test-execution-transport.cjs --lean`. The existing Python suite is the same command without `--lean`. Both launch their own host. The focused interactive Rust test uses a separate OS-assigned port:

```powershell
cargo test --manifest-path apps/local-agent/execution-host/Cargo.toml --features execution-transport --target-dir apps/local-agent/target/transport --locked --offline --lib reviewed_core_lean_http -- --ignored --nocapture
```

## Contract and authority

The four same-origin POST routes are `/host/execution/lean/{capabilities,prepare,status,cancel}`. They use the existing exact Host, Origin, same-origin Fetch Metadata, JSON and session capability checks. Capabilities accepts only `{"version":1}`. Prepare requires the eight fields illustrated below, including the source. Control requests contain exactly version, host epoch and request ID. Prepare returns 202, status/cancel/capabilities return 200. The 32-character epoch is shared with Python. IDs, safe integer revision, UTF-8, digest, body sizes and HTTP errors follow Python v1. Prepare bodies are bounded at 50,176 bytes and control bodies at 1,024. The response ceiling is 819,200 serialized bytes.

One host mutex governs admission and retained history for both languages. The authenticated session owns the record, and status/cancel additionally check its language. One pending or executing request occupies the slot. There are at most 32 retained records per session. Pending review expires in 60 seconds. Session loss cancels outstanding work. The host joins the worker during graceful shutdown. Lost transport gives the browser an unknown outcome. The review fingerprint includes the language, Windows actor, host epoch, request ID, digest, build and policy. The final reservation compares source bytes and rechecks session ownership, language, cancellation and expiry. The native review displays escaped source, request ID, digest, pinned toolchain, limits and local-user permissions. Notebook and cell metadata provide client correlation only.

**Runtime and policy.** The adapter checks the reviewed Lean 4.35.0 Windows manifest, absolute Elan path, required file sizes and SHA-256 hashes, and x64 PE header. It invokes the pinned executable with `--trust=0 --threads=1 --json Cell.lean` in the private per-request directory. The launch environment supplies validated SystemRoot. There is no Lake invocation, project selector, package installation or Mathlib configuration. The Job Object uses 512 MiB aggregate committed memory, 5 seconds aggregate user CPU, 10 seconds execution wall, three processes, kill-on-close and 65,536 captured bytes per stream. The OS queries the effective limits before resume. CPU quota timing is approximate.

With the initial 128 MiB configuration, Lean returned exit 1 while reading the existing 13,146,128-byte `Init/Data/BitVec/Lemmas.olean.private` under implicit Init. Earlier small spike files used an explicit narrow prelude. The 512 MiB profile and bounded CPU/wall allowance worked with the mandatory unmodified theorem. This experiment establishes a working profile, without determining the minimum memory requirement or attributing the first read error conclusively to memory. Python retains 128 MiB, 2 seconds CPU and 5 seconds wall. A private policy adapter reuses the unchanged Windows supervisor source with its own closed policy type, participates in the shared creation lock and registers its join handle in the normal shutdown list.

**Diagnostics.** Exit zero maps to `completed`; a Lean exit 1 maps to `lean_error` with the original diagnostics. A failed launch, toolchain validation error, unexpected nonzero exit, or unconfirmed cleanup maps to `failed`. Exit 1 can include import/read failures. Diagnostic lines and other user output are untrusted. Valid records have string `severity`, string `data`, and potentially `pos` / nullable `endPos` with one-based lines and zero-based columns. Terminals preserve both streams in `utf8` or lossless `hex`. Unknown formats should be presented as escaped raw data. Warnings can accompany exit zero. An axiom declaration can produce empty streams. The transport supplies no theorem certification or axiom audit. Lean metaprogramming can perform IO with the Windows user's filesystem and network authority.

The source passed to Lean is rehashed and held against writes/deletion through execution. Graceful cleanup removes the private staging directory. Abrupt host termination can leave the private compiler input `Cell.lean`, directory and any files written by reviewed source. Source and diagnostics are never stored in canonical notebook records by the host. Same-user tampering and hostile code are outside this experiment.

## Release protocol fixtures

In these captured JSON Lines, `row` and `kind` are QA labels. Only `record` is the wire object. The wire response for `duplicate` had HTTP 409. The valid status/cancel request uses the same version, epoch and request ID shown in the active record.

```jsonl
{"row":"all","kind":"capabilities","record":{"host_epoch":"5203a7593d561cfeae6088ef28b5cdfc","lean_available":true,"version":1}}
{"row":"modus","kind":"prepare","record":{"version":1,"host_epoch":"5203a7593d561cfeae6088ef28b5cdfc","request_id":"7eb38299cce17fa968901b55729a3b86","notebook_id":"demo","notebook_revision":1,"cell_id":"cell_1","source":"theorem modus_ponens (P Q : Prop)\n    (h₁ : P → Q) (h₂ : P) : Q := by\n  exact h₁ h₂","source_sha256":"9a64c84fb1bad9065ae7880f2ef9923ef337c97aa7cef7eff3306f28045b0e77"}}
{"row":"modus","kind":"active","record":{"cell_id":"cell_1","host_epoch":"5203a7593d561cfeae6088ef28b5cdfc","notebook_id":"demo","notebook_revision":1,"request_id":"7eb38299cce17fa968901b55729a3b86","source_sha256":"9a64c84fb1bad9065ae7880f2ef9923ef337c97aa7cef7eff3306f28045b0e77","state":"awaiting_review","version":1}}
{"row":"modus","kind":"duplicate","record":{"code":"duplicate_request","version":1}}
{"row":"modus","kind":"terminal","record":{"cell_id":"cell_1","cleanup_confirmed":true,"duration_ms":1251,"exit_code":0,"host_epoch":"5203a7593d561cfeae6088ef28b5cdfc","notebook_id":"demo","notebook_revision":1,"pipes_closed":true,"reason":"completed","request_id":"7eb38299cce17fa968901b55729a3b86","runtime":{"arch":"x86_64-w64-windows-gnu","build":"eb6cafb7290e8bd5f2937522d8d804f58f02bafc","implementation":"Lean","version":"4.35.0"},"source_sha256":"9a64c84fb1bad9065ae7880f2ef9923ef337c97aa7cef7eff3306f28045b0e77","state":"completed","stderr":{"data":"","encoding":"utf8"},"stdout":{"data":"","encoding":"utf8"},"version":1}}
{"row":"invalid","kind":"terminal","record":{"cell_id":"cell_1","cleanup_confirmed":true,"duration_ms":1234,"exit_code":1,"host_epoch":"5203a7593d561cfeae6088ef28b5cdfc","notebook_id":"demo","notebook_revision":1,"pipes_closed":true,"reason":"lean_error","request_id":"26862c03b473afe305ef5af3d7a16461","runtime":{"arch":"x86_64-w64-windows-gnu","build":"eb6cafb7290e8bd5f2937522d8d804f58f02bafc","implementation":"Lean","version":"4.35.0"},"source_sha256":"769d455cb265d441364354ebe5f9c0223883acf656c053f23aa4c4f2b3531604","state":"lean_error","stderr":{"data":"","encoding":"utf8"},"stdout":{"data":"{\"caption\":\"\",\"data\":\"Tactic `rfl` failed: Expected the goal to be a binary relation\\n\\nHint: Reflexivity tactics can only be used on goals of the form `x ~ x` or `R x x`\\n\\n⊢ False\",\"endPos\":{\"column\":25,\"line\":1},\"fileName\":\"Cell.lean\",\"isSilent\":false,\"keepFullRange\":false,\"kind\":\"[anonymous]\",\"pos\":{\"column\":22,\"line\":1},\"severity\":\"error\"}\n","encoding":"utf8"},"version":1}}
{"row":"sorry","kind":"terminal","record":{"cell_id":"cell_1","cleanup_confirmed":true,"duration_ms":1233,"exit_code":0,"host_epoch":"5203a7593d561cfeae6088ef28b5cdfc","notebook_id":"demo","notebook_revision":1,"pipes_closed":true,"reason":"completed","request_id":"0fe04f98fd337f4bf7a391a579daf1e3","runtime":{"arch":"x86_64-w64-windows-gnu","build":"eb6cafb7290e8bd5f2937522d8d804f58f02bafc","implementation":"Lean","version":"4.35.0"},"source_sha256":"ca4123db2af56655a0f978b8fd2c378d1940c36d90ce1107d2e625a45e534fe1","state":"completed","stderr":{"data":"","encoding":"utf8"},"stdout":{"data":"{\"caption\":\"\",\"data\":\"declaration uses `sorry`\",\"endPos\":{\"column\":7,\"line\":1},\"fileName\":\"Cell.lean\",\"isSilent\":false,\"keepFullRange\":false,\"kind\":\"hasSorry\",\"pos\":{\"column\":0,\"line\":1},\"severity\":\"warning\"}\n","encoding":"utf8"},"version":1}}
{"row":"cancel","kind":"running","record":{"cell_id":"cell_1","host_epoch":"5203a7593d561cfeae6088ef28b5cdfc","notebook_id":"demo","notebook_revision":1,"request_id":"b95bc5a195127e0ca8d686569207f166","source_sha256":"a06699a1f25d03aacd073a87e26e8e9d1c3881523297a1ed61fa78b202ccdb23","state":"running","version":1}}
{"row":"cancel","kind":"cancel_requested","record":{"cell_id":"cell_1","host_epoch":"5203a7593d561cfeae6088ef28b5cdfc","notebook_id":"demo","notebook_revision":1,"request_id":"b95bc5a195127e0ca8d686569207f166","source_sha256":"a06699a1f25d03aacd073a87e26e8e9d1c3881523297a1ed61fa78b202ccdb23","state":"cancel_requested","version":1}}
```

## Browser observations

| Fixed case | Observed result |
| --- | --- |
| Native decline | `denied/not_approved`, null exit and process measurements. No Lean child before Run. |
| Valid, invalid proof, syntax, missing import | `completed` for modus ponens. Exit 1 and located error JSON for each negative example. |
| Explicit sorry and admit | Both `completed` with genuine `hasSorry` warnings. |
| Custom axiom used | `completed`, exit 0, empty stdout and stderr. |
| Timeout | Fixed `#eval IO.sleep 30000` returned `timed_out`, 10,759 ms including review, cleanup and pipe closure confirmed. |
| Authenticated cancel | Observed real Lean process, `running → cancel_requested → cancelled`; retained process handle signalled. |
| Host shutdown | Stop during the sleeping Lean process signalled its handle and the host exited 0. There is no post-shutdown HTTP result. |
| Language and session isolation | Busy in both directions. Cross-language status/cancel and replacement-session lookup returned 404. Duplicate prepare returned 409, stale epoch 409, digest mismatch 400. Terminal cancel returned the identical terminal record. |

A first QA driver missed an active compiler because of Windows path representation. Matching the test-owned parent and normalizing the executable path fixed the observer. The fixed source genuinely reached the wall deadline in a separate run. The final driver observed both cancellation and shutdown through retained process handles.

## Scope of integration

IACP-01 v1.0.0. ASTRA-0001 proposed the identity and requested fixed-port coordination. NEON-0001 accepted the proposed identity and diagnostic stream contract, granted Astra the fixed-port window and requested captured fixtures. ASTRA-0002 published the measured policy decision and diagnostic example. ASTRA-0003 published captured protocol records. The final editor Run, stale-result display, and Markdown/Plot UI acceptance belong to integration with Neon's frontend on the merged native contract.

Suggested commit: `feat(local-agent): check reviewed core Lean cells over authenticated loopback`

Suggested PR: **LEAN-EXEC-01A — native Windows core Lean source checking**

## Verification totals and inventory

| Check | Final observed result |
| --- | --- |
| Release Chromium Lean matrix | 11 accepted Lean requests. One declined, ten approved. Ten terminal HTTP records plus one intentional graceful host stop observed externally. |
| Existing release Chromium CPython matrix | Passed all assertions for 12 accepted requests and 9 approved launches. Three additions returned actual `30\r\n`, with 180 host handles after each. |
| Experimental host Rust | 27 library and 2 binary tests passed. The opt-in interactive test was separately invoked and passed its four fixed-source cases. |
| Ordinary diagnostic-only Rust host | 25 library and 2 binary tests passed, including authenticated rejection of every Python and Lean execution endpoint. |
| Native runner Rust | 5 passed, including inherited Windows handle tests and repeated owner-reviewed Python execution. |
| Integrity | 14 trusted inputs verified, 9 verifier tests passed. Two retained N01 manifests matched the reviewed digests. All 19 and 21 source identities matched in both trees, and all three retained binaries matched size and SHA-256. |
| Build and hygiene | Locked/offline release builds passed. Rust formatting, focused Clippy with warnings denied across the three manifests, and diff checks passed. |

Complete change inventory relative to `apps/local-agent/`:

- Host: `execution-host/src/transport.rs`, `execution-host/src/lean_http_tests.rs`, `src/main.rs`, `src/notebook_host/http_tests.rs`.
- Runtime: `python-exec/Cargo.toml`, `python-exec/src/lib.rs`, `python-exec/src/manual.rs`, `python-exec/src/python_spike.rs`, `python-exec/src/lean_spike.rs`, `python-exec/src/lean_policy.rs`, `python-exec/src/reviewed_supervisor.rs`.
- QA and handoff: `scripts/test-execution-transport.cjs`, `scripts/test-transport-window.ps1`, `scripts/test-lean-transport.cjs`, `scripts/lean-transport-samples.json`, `docs/LEAN-EXEC-01A-NATIVE-CHECKER.md`.

### Append-ready progress entry

**2026-11-25 · LEAN-EXEC-01A · Native component ready for owner review.** On base `a450144f`, the explicitly enabled Windows host checked the owner-reviewed core Lean `modus_ponens` snapshot submitted by authenticated Chromium. Exit 0, 1,251 ms including review, process cleanup and pipe closure confirmed. Invalid proof, syntax and missing import returned actual error diagnostics. Both placeholder variants produced warnings, and a custom axiom yielded exit 0. One shared slot, session/language isolation, denial, cancellation, timeout, graceful host termination and the existing CPython browser path were exercised. Core Lean uses a separate bounded policy. The ordinary diagnostic artifact rejected all execution routes. Native fixtures, counts, policy measurements and limitations are in the local-agent handoff. Next: reconcile Neon's final editor with the native fixtures and run real editor acceptance after human-controlled integration.
