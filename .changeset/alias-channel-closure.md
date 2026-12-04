---
"@kerith/core": patch
"@kerith/app": patch
"@kerith/identifiers": patch
"create-kerith": patch
---

docs(alias-channel): close the alias-channel gaps and align the scaffold.

- **`@kerith/core`**: `kerith sync-types` now infers the factory return type with the TypeScript
  checker (including awaited async factories and generic factories) and falls back to `unknown`
  when a type cannot be referenced safely. It no longer emits an unusable `@kerith/app` import
  when that module is not resolvable. `sync-preload` and `build` generate
  `.kerith/alias-table.json`, including compiled output paths for production.
- **`@kerith/app`**: corrected the alias-channel documentation — the alias default export is the
  factory value (not the declaring file), `lazy`/`timeout`/`required`/`dispose` are honored, and
  only `Config`, `Client`, `Store`, `Provider`, and `Adapter` are part of the catalog. Added
  `MIGRATION.md` for the file-based → factory-value change.
- **`@kerith/identifiers`**: alias identifiers expose a generic signature
  `<T>(name, factory: () => T | Promise<T>, options?)`, so factory return types flow into
  `sync-types`.
- **`create-kerith`**: the `alias` stub now generates `src/infrastructure/app.config.ts` using the
  scanner's naming convention; every channel stub lives under `src/infrastructure/` and is
  imported from `server.ts` before `createApp()`. The synthetic `Module('channels')` file is no
  longer generated.
