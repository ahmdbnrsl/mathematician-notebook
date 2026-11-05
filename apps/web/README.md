# Notebook Shell V0

Run `pnpm install --frozen-lockfile`, then `pnpm dev` in this directory. Open http://127.0.0.1:5173. Keep that origin and browser profile consistent: IndexedDB data is origin-specific. No account or Rust runtime is required.

`pnpm build`, `pnpm typecheck`, `pnpm lint` (TypeScript static checks), and `pnpm test` verify this slice. `pnpm dev` binds only loopback and fails if port 5173 is occupied.

Create a notebook, add Markdown cells, edit or preview, then explicitly Save notebook. A failed save retains the open draft. Conflicting tab writes are rejected transactionally; copy unsaved text before reopening the saved version. Malformed/future records are hidden and retained. Closing with unsaved changes requests a browser warning; this is not crash recovery.

Storage is IndexedDB schema 1 with stable IDs, ordered cells, timestamps and optimistic revisions. Browser storage is not a backup; clearing site data removes notebooks. No sync, filesystem export, runtime execution or offline asset cache is provided. The localhost server must be running for reload. React Markdown skips raw HTML and filters link protocols; no raw HTML insertion is used.
