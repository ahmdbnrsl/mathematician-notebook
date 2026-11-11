# Mathematical Research Notebook UI Lab

Independent visual development workspace generated from the product's actual presentation components. The banner and scenario selector are lab-only. No IndexedDB, Rust, cloud, credentials or mathematical execution. All interactions are disposable in-memory fixtures; reload resets them.

Node 22.14+ and pnpm 12.16.1. From this folder:

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm typecheck
pnpm build
pnpm dev
```

Open http://127.0.0.1:5174 (strict loopback). If occupied, stop and identify the listener; do not kill unrelated services. Read UI-RULES.md. Shared source lives in src/ui; trusted read-only props in src/contracts. Fonts and notices are under public/fonts. Choose fixtures in the labeled toolbar; resize the browser for responsive review. Dependencies and build configuration are reviewed separately from visual sync.

sync-manifest.json lists exact approved mappings. .ui-lab-origin.json identifies the product baseline. AI-STUDIO-PROGRESS.md uses UI-NNN entries. Git initialization and remote attachment are deliberately left to the owner. The product tools/ui-lab/README.md documents first push, GitHub App setup and manual integration. Do not overwrite this workspace with another bootstrap; use a reviewed refresh branch.
