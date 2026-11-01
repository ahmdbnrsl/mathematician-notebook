# Agent Skills Evaluation — Karpathy Guidelines

**Date:** 2026-11-01  
**Status:** Reviewed; installation deferred  
**Input:** `andrej-karpathy-skills-main.zip` (user-provided archive)  
**Purpose:** Identify reusable guidance for Codex without introducing duplicate, conflicting instructions.

## 1. Inspected archive

The archive contains one actual skill definition: `skills/karpathy-guidelines/SKILL.md`. Other material includes `CLAUDE.md`, `CURSOR.md`, `.cursor/rules/karpathy-guidelines.mdc`, `EXAMPLES.md`, readmes, and Claude plugin manifests. These are not multiple independent skills. The archive describes its guidance as inspired by Andrej Karpathy's observations; do not assume that Karpathy authored the repository.

## 2. Rule mapping

| Upstream principle | Project rule | Result |
|---|---|---|
| Think Before Coding | `docs/AGENT-rules/workflow.md` | Already adapted |
| Simplicity First | `workflow.md`, `code-quality.md` | Already adapted |
| Surgical Changes | `code-quality.md` | Already adapted |
| Goal-Driven Execution | `workflow.md`, `testing.md`, `definition-of-done.md` | Already adapted |

## 3. Recommendation

**Do not install the archive wholesale.** Its Claude plugin and Cursor rule entrypoints do not directly establish Codex instructions. Including duplicate copies of the guidance in root `AGENTS.md`, topic rules, and custom skill simultaneously could produce redundant instructions and maintenance drift.

Use the seven project-specific agent rules as authoritative. Later, root `AGENTS.md` should link to those rules succinctly. Consider a Codex-native reusable skill *only* if the same coding workflow will be reused across multiple repositories; this is not required for the current project.

If creating a skill, review current Codex skill format first; use a scoped description, concise `SKILL.md`, clear trigger, and avoid duplicating project-specific architecture or sensitive configuration.

## 4. Safety and licensing notes

- Inspect external skills before installation and treat skill content as untrusted instructions until reviewed.
- Do not run install scripts, package manager commands, or plugin manifests solely because an archive recommends them.
- Upstream `SKILL.md` declares MIT; verify any additional license and attribution requirements before redistributing verbatim source material. Current project rules are adapted guidance, not copied skill distribution.

## 5. Decision and next step

- **Decision:** No skill installation at this stage. Keep guidance in existing topic-specific rules.
- **Verification:** Archive entries and actual `SKILL.md` contents inspected locally; project rule mapping checked. No installation, application test, or network execution performed.
- **Next:** Perform a file-by-file consistency audit of all specifications and agent rules; reconcile outdated document versions and paths. Afterwards author root `AGENTS.md` last, then package final ZIP.
