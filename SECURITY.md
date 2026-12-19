# Security Policy

## Project Maturity & Supported Scope

**Sigmath Notebook** (`mathematician-notebook`) is currently in an **internal preview** stage (`0.1.0-preview.1`). Official signed public releases have not yet been published. Security reports against the latest commit on the `main` branch are welcomed and triaged on a best-effort basis.

| Target | Supported |
|---|---|
| `main` branch (latest commit) | Yes |
| Historical feature/spike branches | No |

---

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, discussions, or pull requests.**

Instead, submit a private report using **GitHub Private Vulnerability Reporting (Security Advisories)**:

- https://github.com/ahmdbnrsl/mathematician-notebook/security/advisories/new

### What to Include

To help us reproduce and assess the issue quickly, please include:

- The affected component (`apps/web`, `apps/server`, `apps/local-agent`, installer/provisioner, or CI/tooling) and commit SHA.
- A clear description of the vulnerability and the security boundary it violates.
- Minimal reproduction steps or a proof-of-concept (without targeting third-party infrastructure or other users' accounts).
- Any suggested mitigation or patch, if known.

### Response Process

- We aim to acknowledge new private reports within **7 days**.
- Once confirmed, we will coordinate a fix and disclosure timeline with the reporter before publishing an advisory.

---

## Documented Security Boundaries & Known Limitations

When evaluating or testing Sigmath Notebook, please keep the following intentional architecture boundaries and current preview limitations in mind:

1. **Notebook code is untrusted:** Importing, opening, editing, or synchronizing a notebook must never auto-execute Python or Lean code. Execution is manual by default and requires explicit user action and native per-run review in experimental execution mode.
2. **Not a hostile-code sandbox:** Local Python 3 and Lean 4 execution on Windows uses managed runtimes, explicit opt-in mode, per-request native review, and Windows Job Object resource/lifetime limits (memory, CPU, wall-clock). It does **not** currently provide VM-grade or container-grade isolation against malicious local code.
3. **Same-user localhost boundary:** The local host binds to IPv4 loopback (`127.0.0.1`) with per-session capabilities and native browser pairing consent. Same-user local process interference (e.g., listener replacement by another process running under the same OS user account) is a documented residual risk.
4. **Cloud server isolation:** The optional cloud API (`apps/server`) never executes notebook code. Cloud document sync (`CLOUD_DOCUMENT_SYNC_ENABLED`) and public release downloads (`SIGMATH_PUBLIC_RELEASE_APPROVED`) remain **fail-closed / off by default**.
5. **Markdown & plot safety:** Web Markdown rendering disallows raw HTML injection and filters unsafe link protocols; plot expressions are parsed with a restricted AST evaluator without `eval`/`Function`.
6. **Signing & distribution:** Preview Windows installers are currently unsigned (`NotSigned`) internal prototypes; public distribution remains gated behind Authenticode signing, clean VM verification, and explicit owner approval.

For internal contributor and agent security rules, see [`docs/AGENT-rules/security.md`](docs/AGENT-rules/security.md).
