# Sigmath Notebook — Public Release & Distribution Runbook

**Scope:** Repository-only maintainer procedure for `apps/server` controlled production deployment and Windows x64 public installer activation.
**Policy:** Public installer downloads, search-engine indexing, and cloud document synchronization all default to **off** (fail-closed). Never commit real secrets, tokens, internal paths, or unapproved release values.

---

## 1. Release Gate Model & Trust Boundaries

`apps/server/src/lib/releases.ts` separates three distinct gates:

1. **Structurally valid artifact metadata (`validateReleaseArtifactMetadata`):** Validates semantic version, strict ISO-8601 publication date/timestamp, 40-hex Git commit SHA, safe `.exe` filename, exact non-loopback HTTPS host allowlist, HTTPS URL (standard port 443, no query/fragment/credentials/traversal, exact filename suffix), 64-hex SHA-256 digest, positive integer byte length, signing status (`signed` or `unsigned_preview`), clean-VM boolean (`true` or `false`), and optional allowlisted HTTPS notes URL.
   - Structural validity alone **never** enables public download. `unsigned_preview` and `cleanVmVerified=false` remain valid structural metadata solely so historical internal prototypes can be described truthfully.
2. **Verified release eligibility (`evaluatePublicReleaseEligibility`):** Enforces current public distribution policy on structurally valid metadata:
   - `SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED=true` is **mandatory**.
   - `SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS=signed` is **mandatory**. Unsigned public distribution is disabled under the current release policy; do not introduce an unsigned-publication exception without a separate explicit owner policy decision.
3. **Explicit owner publication authorization (`SIGMATH_PUBLIC_RELEASE_APPROVED=true`):** Even when metadata is structurally valid and eligible, public download remains closed unless the project owner explicitly authorizes publication.

> **Critical trust boundary:** Environment variables are **operator declarations**, not independent cryptographic proofs or automated acceptance evidence. The server cannot verify whether a remote host serves a signed binary or whether a clean VM test actually ran. Operators must complete and independently verify every external step below **before** setting the corresponding environment variable.

---

## 2. Operational Release Sequence (Signed-Artifact-First Integrity)

> **Why signing precedes final identity recording and acceptance:** Authenticode signing modifies executable bytes. Signing a packaged executable after build-bound manifest generation breaks sibling hash integrity, and signing `Sigmath-Setup.exe` after recording its SHA-256 or running acceptance invalidates the hash and acceptance evidence. Every final identity record and release acceptance run must reference the **exact signed candidate** intended for public distribution.

Execute these steps in exact order for any public Windows x64 release:

1. **Select the final reviewed native source commit.**
   Confirm that all required native hardening (`RELEASE-01B-R2`), integrated web onboarding (`PLATFORM-01`), reconciled acceptance harness (`RELEASE-INTEGRATION-01`), and any reviewed native presentation work (`RELEASE-01C-NATIVE`) are merged on the target release commit. Record the exact 40-character Git SHA.
2. **Coordinate packaged-executable signing with the native build-bound integrity pipeline.**
   Stage the integrated `apps/web` bundle and native Windows binaries from the clean release commit. Where Authenticode signing of packaged executables (`sigmath-host-manager.exe`, `sigmath-runtime-provisioner.exe`, `notebook-local-agent.exe`, `sigmath-python-host.exe`) is required by the signing policy, coordinate signing **before** finalizing build-bound sibling hash inventories and `release-manifest.json` so installed build-bound verification matches the actual signed binaries.
3. **Build and Authenticode-sign the final Windows installer (`Sigmath-Setup.exe`).**
   Compile the fresh integrated Inno Setup installer from the finalized staged bundle, apply the owner-authorized Authenticode signature to `Sigmath-Setup.exe`, and independently verify the signature (`Get-AuthenticodeSignature`). Only set `SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS=signed` in Step 10 after signature verification succeeds on this final artifact.
4. **Establish authoritative signed installer and manifest identities.**
   **After** final installer signing completes, compute and record the exact byte count, SHA-256 digest, semantic version, commit SHA, and updated `installer-release-manifest.json` binding corresponding to that exact **signed** `Sigmath-Setup.exe` and its packaged `release-manifest.json` hash. Do not reuse pre-signing or pre-integration hashes.
5. **Complete final installed-product acceptance on the exact signed candidate.**
   Run the full end-to-end Windows installed-product acceptance suite (`S01`–`S24`: conflict refusal, wizard cancel, clean install + build-bound verification, lifecycle locks, fresh-HTTPS Python and Lean provisioning, verified reuse, repair, custom IndexedDB notebook preservation across repair and uninstall+reinstall, and clean uninstall) directly against the exact **signed** installer binary and bound manifest from Step 4.
6. **Complete clean Windows VM and machine-level offline verification on the exact signed candidate.**
   Install and verify the exact same **signed** installer from Step 4 on a clean disposable Windows 10/11 x64 VM (zero developer toolchains installed) and verify offline four-cell operation with machine-level networking disconnected (host NIC disabled) after runtime provisioning. Only set `SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED=true` in Step 10 after this exact signed artifact passes.
7. **Enforce strict evidence invalidation on any modification.**
   Any change to packaged executables, web assets, installer scripts, manifests, or Authenticode signatures after Steps 4–6 invalidates the recorded installer identity and affected acceptance/clean-VM evidence. Never re-sign, repackage, or patch an artifact after verification without re-establishing authoritative identities (Step 4) and re-running the required acceptance and clean-VM verification (Steps 5–6).
8. **Stage the exact verified signed artifact on an approved distribution host.**
   Upload the unmodified, verified, signed `Sigmath-Setup.exe` from Step 4 to an owner-approved HTTPS distribution host (standard port 443, exact hostname listed in `SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS`, path ending in `/<SIGMATH_PUBLIC_RELEASE_FILENAME>`).
9. **Independently verify the hosted artifact byte length, SHA-256, and signature.**
   Download the staged installer over HTTPS from the public distribution URL into a clean directory on a separate workspace and confirm its exact byte length, SHA-256 digest, and Authenticode signature match the authoritative signed candidate from Step 4 bit-for-bit.
10. **Configure release metadata from verified signed-artifact evidence.**
    Populate the `SIGMATH_PUBLIC_RELEASE_*` variables in the production secret/config store using only the independently verified signed-artifact values from Steps 1–9, keeping `SIGMATH_PUBLIC_RELEASE_APPROVED=false` until Step 11.
11. **Obtain explicit owner publication authorization.**
    Confirm owner sign-off on the complete signed-candidate evidence package, record the actual UTC publication timestamp (`SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT`), set `SIGMATH_PUBLIC_RELEASE_APPROVED=true`, and roll out the configuration.
12. **Verify the live download page, release catalog, and downloaded artifact identity.**
    Inspect live `/download` and `/releases` responses to confirm displayed version, exact byte size, SHA-256 checksum, signing status, commit SHA, and download link match Step 4 with zero internal paths or secrets exposed. Download `Sigmath-Setup.exe` directly via the live `/download` link and confirm `Get-FileHash .\Sigmath-Setup.exe -Algorithm SHA256` and `Get-AuthenticodeSignature` match Step 4 and Step 9.
13. **Disable public download immediately if an integrity or release issue occurs.**
    If any hash mismatch, broken download, signing defect, or regression is discovered:
    - Immediately set `SIGMATH_PUBLIC_RELEASE_APPROVED=false` (or unset it) in the deployment environment and redeploy/reload so `/download` fails closed with zero `.exe` links.
    - Remove or quarantine the faulty artifact on the distribution host and document the incident before building, signing, and re-verifying a fresh candidate from Step 1.

---

## 3. Environment Variable Reference & Trust Boundaries

### 3.1 Public Release Distribution Variables (`apps/server/src/lib/releases.ts`)

| Variable | Format / Allowed Values | Must Be Verified Externally Before Setting |
|---|---|---|
| `SIGMATH_PUBLIC_RELEASE_APPROVED` | `true` (default off / fail-closed) | Explicit human project-owner publication authorization after Steps 1–10 succeed. |
| `SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS` | Comma-separated exact HTTPS hostnames (e.g. `releases.sigmath.example`; no schemes, ports, paths, wildcards, or loopback) | Confirm every listed host is owner-controlled or an approved immutable release host. |
| `SIGMATH_PUBLIC_RELEASE_URL` | `https://<allowed-host>/.../<filename>` (port 443, no query/fragment/credentials/traversal) | Independently fetched over HTTPS and verified against Step 4 in Step 9. |
| `SIGMATH_PUBLIC_RELEASE_FILENAME` | Safe `.exe` filename (defaults to `Sigmath-Setup.exe`; no `..`) | Exact filename of the staged signed installer artifact. |
| `SIGMATH_PUBLIC_RELEASE_SHA256` | 64-character lowercase hexadecimal SHA-256 | Authoritative post-signing SHA-256 recorded in Step 4 and independently re-verified in Step 9. |
| `SIGMATH_PUBLIC_RELEASE_SIZE_BYTES` | Positive integer byte count | Authoritative post-signing byte length recorded in Step 4 and independently re-verified in Step 9. |
| `SIGMATH_PUBLIC_RELEASE_VERSION` | Semantic version (e.g. `0.1.0-preview.2`) | Matches the signed installer build version and manifest. |
| `SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT` | Strict ISO-8601 date (`YYYY-MM-DD`) or UTC/offset timestamp (`YYYY-MM-DDTHH:mm:ssZ`) | Actual UTC publication timestamp recorded at authorization time in Step 11 (never invented ahead of approval). |
| `SIGMATH_PUBLIC_RELEASE_COMMIT` | 40-character lowercase hexadecimal Git SHA | Exact reviewed source commit built in Step 2. |
| `SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS` | `signed` required for public availability (`unsigned_preview` is structurally valid but refused for public distribution) | Valid Authenticode signature verified on the final binary in Step 3 and re-verified in Step 9. |
| `SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED` | `true` required for public availability (`false` is structurally valid but refused for public distribution) | Clean disposable Windows x64 VM and machine-level offline acceptance passed on the exact signed candidate in Step 6. |
| `SIGMATH_PUBLIC_RELEASE_NOTES_URL` | Optional `https://<allowed-host>/...` URL (port 443, no credentials) | Optional public release notes hosted on an allowlisted HTTPS host. |

### 3.2 Public Site Origin & Indexing Variables (`apps/server/src/lib/siteConfig.ts`)

| Variable | Format / Allowed Values | Behavior & Boundary |
|---|---|---|
| `SIGMATH_PUBLIC_SITE_URL` | Exact HTTPS non-loopback origin without path/query/hash (e.g. `https://sigmath.example`) | Sets canonical origin when indexing is enabled. Unset by default; never invent a real domain. |
| `SIGMATH_ALLOW_INDEXING` | `true` (default `false`) | Requires **both** `SIGMATH_ALLOW_INDEXING=true` **and** a valid non-loopback HTTPS `SIGMATH_PUBLIC_SITE_URL` to emit `index, follow`, canonical links, `Allow: /` in `/robots.txt`, and URLs in `/sitemap.xml`. |

> **Security note on `noindex` and `robots.txt`:** `<meta name="robots" content="noindex, nofollow">`, `Disallow:` entries in `/robots.txt`, and omitting `/account` and `/api/` from `/sitemap.xml` are **search-engine crawler hints only**. They are **NOT** access-control mechanisms. Never rely on robots or sitemap exclusions to protect private data, authentication endpoints, or unpublished release artifacts; enforce real server-side authentication, authorization, and fail-closed gates on every protected route and asset.

---

## 4. Production Configuration Checklist

Verify every item using placeholder-free secrets stored exclusively in the deployment secret manager (never in client bundles, desktop installers, or Git):

- [ ] **Public Site URL (`SIGMATH_PUBLIC_SITE_URL`):** Set to exact production HTTPS origin (e.g. `https://sigmath.example`) with no trailing path, query string, or loopback address.
- [ ] **Indexing Policy (`SIGMATH_ALLOW_INDEXING`):** Keep `false` (unset) on staging/preview deployments. Confirm `/robots.txt` returns `Disallow: /`, `/sitemap.xml` returns an empty `<urlset>`, and HTML includes `noindex, nofollow`. Only set `SIGMATH_ALLOW_INDEXING=true` when the production domain is approved for search indexing, and verify `/account` still serves `noindex, nofollow` and `/robots.txt` disallows `/account` and `/api/`.
- [ ] **Cloud Account Configuration (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `CLOUD_SESSION_SECRET`):**
  - `GOOGLE_CLIENT_ID` ends in `.apps.googleusercontent.com`.
  - `GOOGLE_CLIENT_SECRET` is a server-only production OAuth client secret (never exposed in client code).
  - `CLOUD_SESSION_SECRET` is an independently generated 32+ character cryptographically random secret (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`).
- [ ] **OAuth Callback & Origin Consistency (`CLOUD_API_PUBLIC_URL`, `CLOUD_ALLOWED_WEB_ORIGINS`):**
  - `CLOUD_API_PUBLIC_URL` uses `https://` in production (e.g. `https://api.sigmath.example` or `https://sigmath.example`) and matches the exact authorized redirect URI registered in Google Cloud Console: `${CLOUD_API_PUBLIC_URL}/api/v1/auth/google/callback`.
  - `CLOUD_ALLOWED_WEB_ORIGINS` lists exact comma-separated allowed origins (never `*`). In production (`NODE_ENV=production`), `http://` origins are ignored by `loadServerConfig`.
- [ ] **Database Configuration (`DATABASE_URL`, `CLOUD_DATABASE_ENV`, `ALLOW_DEV_MIGRATIONS`):**
  - `DATABASE_URL` points to the intended Neon PostgreSQL branch with `?sslmode=require` (never shared between dev and prod, never distributed to local desktop software).
  - `ALLOW_DEV_MIGRATIONS=false` (never enable dev migration shortcuts in production).
  - `CLOUD_DATABASE_ENV` matches the target environment (`production` for production deployments).
- [ ] **Cloud Document Synchronization Gate (`CLOUD_DOCUMENT_SYNC_ENABLED`):**
  - Keep `CLOUD_DOCUMENT_SYNC_ENABLED=false` unless separately authorized, migrated, and live-verified.
- [ ] **Release Metadata (`SIGMATH_PUBLIC_RELEASE_*`):**
  - Keep `SIGMATH_PUBLIC_RELEASE_APPROVED=false`, `SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS=unsigned_preview`, and `SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED=false` until Steps 1–11 above pass on the exact final signed binary.

### Fail-Closed Placeholder Template (Do Not Use Unverified Affirmative Values)

```dotenv
# Public site & SEO (fail-closed default: keep SIGMATH_ALLOW_INDEXING=false until approved)
SIGMATH_PUBLIC_SITE_URL=https://sigmath.example
SIGMATH_ALLOW_INDEXING=false

# Cloud API & OAuth (server secret manager only; never commit real credentials)
CLOUD_API_PUBLIC_URL=https://sigmath.example
CLOUD_ALLOWED_WEB_ORIGINS=https://sigmath.example
DATABASE_URL=postgresql://USER:PASSWORD@YOUR-NEON-HOST/DBNAME?sslmode=require
CLOUD_DATABASE_ENV=production
ALLOW_DEV_MIGRATIONS=false
CLOUD_DOCUMENT_SYNC_ENABLED=false
GOOGLE_CLIENT_ID=REPLACE_WITH_GOOGLE_CLIENT_ID.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=REPLACE_WITH_GOOGLE_CLIENT_SECRET
CLOUD_SESSION_SECRET=REPLACE_WITH_AT_LEAST_32_CHAR_RANDOM_SECRET

# Public Windows installer release gate (STRICTLY FAIL-CLOSED defaults below)
# Set SIGNING_STATUS=signed only after Step 3 & Step 9 Authenticode verification.
# Set CLEAN_VM_VERIFIED=true only after Step 6 clean VM + offline verification on that signed binary.
# Set APPROVED=true only after Step 11 explicit owner publication authorization.
SIGMATH_PUBLIC_RELEASE_APPROVED=false
SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS=releases.sigmath.example
SIGMATH_PUBLIC_RELEASE_URL=https://releases.sigmath.example/REPLACE_WITH_VERSION/Sigmath-Setup.exe
SIGMATH_PUBLIC_RELEASE_FILENAME=Sigmath-Setup.exe
SIGMATH_PUBLIC_RELEASE_SHA256=REPLACE_WITH_VERIFIED_SIGNED_64_HEX_SHA256
SIGMATH_PUBLIC_RELEASE_SIZE_BYTES=REPLACE_WITH_VERIFIED_SIGNED_BYTE_LENGTH
SIGMATH_PUBLIC_RELEASE_VERSION=REPLACE_WITH_APPROVED_SEMVER
SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT=REPLACE_WITH_ACTUAL_UTC_ISO8601_TIMESTAMP
SIGMATH_PUBLIC_RELEASE_COMMIT=REPLACE_WITH_40_HEX_GIT_COMMIT_SHA
SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS=unsigned_preview
SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED=false
```
