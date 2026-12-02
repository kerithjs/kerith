# Migrating alias-channel declarations

This note covers the change from **file-based aliases** (early `2.0.0` alphas) to
**factory-value aliases** (current).

## What changed

**Before:** `@config/app` resolved to the declaring file, so
`import appConfig from '@config/app'` returned that file's `export default`. Declarations
usually needed a manual `export default` workaround, and `lazy`/`timeout`/`required` had no
effect.

**Now:** `@config/app` resolves to the **value returned by the factory** passed to
`Config('app', factory)`. The alias exposes only that value as its default export:

```ts
// src/infrastructure/app.config.ts
import { Config } from '@kerith/identifiers';

Config('app', () => ({
  port: Number(process.env.PORT ?? 3000),
}));
```

```ts
import appConfig from '@config/app'; // { port: 3000 }
```

The declaring file's own exports are **no longer reachable through the alias**.

## Migration steps

1. **Remove the `export default` workaround.** It is ignored by the alias and can shadow the
   factory value.
2. **Put the real value in the factory's return.** If the declaration previously exported a
   constant, return it from the factory instead.
3. **Import the alias root as a default import.** Named imports (`import { x } from '@config/app'`)
   are not synthesized, and subpaths (`@config/app/x`) throw `ALIAS_INVALID`.
4. **Use direct file imports for anything else.** If other code needs a helper co-located with
   the declaration, import the file directly (or move the helper elsewhere) — the alias does not
   re-export it.
5. **Re-run the generators.** `kerith sync-types` (or `sync-tsconfig`) refreshes the type
   declarations, and `kerith sync-preload`/`kerith build` refreshes `.kerith/preload.js` and
   `.kerith/alias-table.json`.

## Options are now real

`lazy`, `timeout` (`0` disables it), `required`, and `dispose` are validated at declaration time
and honored by the runtime. Existing third arguments keep working; if you passed something else
as the third argument, it is now validated and may throw `ALIAS_INVALID`.

## Types

`kerith sync-types` emits a default-export declaration per alias. Prefer an explicit
`KerithAliasTypes` entry when inference cannot name the type; otherwise inference is used, and
`unknown` is the safe fallback. Casts may still be required — see
[`docs/concepts/alias-channels.md`](../../docs/concepts/alias-channels.md#6-typing).
