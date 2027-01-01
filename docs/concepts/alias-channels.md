# Alias channels

The **alias channel** turns a factory function into an importable module. When a file
declares `Config('app', factory)`, the specifier `@config/app` becomes a real ESM import whose
**default export is the value returned by `factory`** — not the declaring file, and not the
file's own exports.

```ts
// src/infrastructure/app.config.ts
import { Config } from '@kerith/app';

Config('app', () => ({
  port: Number(process.env.PORT ?? 3000),
}));
```

```ts
// src/server.ts
import appConfig from '@config/app'; // { port: 3000 }
```

The factory runs **once** and the instance is memoized, so repeated imports do not re-run the
factory. The declaring file is still a normal source file (it must exist on disk and it is
compiled like any other file); what changes is what the alias specifier evaluates to.

---

## 1. Identifiers and prefixes

Only five alias-channel identifiers are part of the current catalog. Each one owns a prefix:

| Identifier | Prefix      | Use it for                                                                 |
| ---------- | ----------- | -------------------------------------------------------------------------- |
| `Config`   | `@config/`  | Plain configuration objects. No I/O; must return a non-null object.         |
| `Client`   | `@client/`  | Connections and SDK/driver handles to external infrastructure.             |
| `Store`    | `@store/`   | State stores, caches, and persistence facades with read/write semantics.    |
| `Provider` | `@provider/`| Services and composition roots (e.g. `EmailService`, `Clock`).              |
| `Adapter`  | `@adapter/` | Implementations of a port that talk to a specific external system.          |

`Vault`, `Publisher`, and `Tracer` appear in some older docs but are **not** part of the
current catalog and are not discovered by the scanner.

All five identifiers use the same runtime resolution, memoization, options, and disposal
behavior. Their distinction is semantic and organizational: choose the identifier that best
describes the value your application exposes.

### Client vs. Store (Redis example)

The distinction is about **what the value is**, not which library produced it:

- **`Client` — a connection/SDK handle you use directly.**
  ```ts
  // src/infrastructure/redis.client.ts
  import { Client } from '@kerith/app';
  import { createClient } from 'redis';

  Client('redis', async () => {
    const redis = createClient({ url: process.env.REDIS_URL });
    redis.on('error', (err) => console.error('[redis]', err));
    await redis.connect();
    return redis;
  }, {
    dispose: async (redis) => { await redis.quit(); },
  });
  ```
  Consume it as `import redis from '@client/redis'`.

- **`Store` — your own facade over Redis** (sessions, cache keys, repositories).
  ```ts
  // src/infrastructure/session.store.ts
  import { Store } from '@kerith/app';
  import redis from '@client/redis';

  Store('session', () => new SessionStore(redis));
  ```
  Consume it as `import sessionStore from '@store/session'`.

Rule of thumb: if you `import` a driver/library and call it directly, it is a `Client`. If you
call your own abstraction that happens to persist to Redis, it is a `Store`. Do not register
the same underlying connection twice under two aliases; expose the connection once and build
facades on top of it.

---

## 2. Declaration convention

The scanner discovers declarations **statically**, without executing your application. It looks
under `origin` (usually `src/`) for files matching:

```
**/*.{config,client,store,provider,adapter}.{ts,js,mts,mjs}
```

It ignores `node_modules`, `dist`, `.kerith`, `*.test.*`, `*.spec.*`, and `*.d.ts`.

Within those files it extracts calls to `Config`, `Client`, `Store`, `Provider`, and `Adapter`
and builds the key `<prefix>/<name>` from the identifier's prefix and the **first argument**.
The first argument must be a string literal.

Recommended layout and naming:

```ts
// src/infrastructure/app.config.ts       → @config/app
// src/infrastructure/database.client.ts  → @client/database
// src/infrastructure/session.store.ts    → @store/session
// src/infrastructure/email.provider.ts   → @provider/email
// src/infrastructure/stripe.adapter.ts   → @adapter/stripe
```

- Use **lowercase names that match the file basename**: `Config('app')` in `app.config.ts`.
  The name is what appears after the `/`, so `Client('Database')` would produce
  `@client/Database` — valid, but inconsistent with the convention.
- Declarations can live anywhere under `origin`. `src/infrastructure/` and `src/config/` are
  the common choices. They do **not** need to be inside a `Module()`.
- In application documentation, import identifiers from **`@kerith/app`**. The scaffold imports
  from **`@kerith/identifiers`**, which is also accepted by the scanner.
- Renamed imports (`import { Client as K }`) are not supported in v1: the scanner emits a
  warning and skips them.
- A name cannot be empty or contain `/` or whitespace (`INVALID_IDENTIFIER_NAME`).

Because discovery is static, an alias works even if its declaring file has not been imported
yet: the bootstrap installs the `key → file` table before modules are evaluated and imports the
declaring file on first access.

---

## 3. Importing an alias

```ts
import appConfig from '@config/app'; // default export = factory value
```

- Only the **default export** is exposed. Named exports are not synthesized, and the alias does
  **not** re-export the declaring file's own exports.
  ```ts
  // Do not rely on this:
  import { helper } from '@config/app';
  ```
  If you need other values from the file, use a direct relative/file import instead.
- **Subpaths are not supported.** `@config/app/database` throws `ALIAS_INVALID`. Import the
  alias root and read a property from the instance.
- Importing an undeclared channel alias produces `ALIAS_NOT_FOUND`, with a "did you mean"
  suggestion when a similar key exists.

---

## 4. Options

Every alias identifier accepts an optional third argument:

```ts
Client('db', () => createPool(...), {
  lazy: false,
  timeout: 30_000,
  required: true,
  dispose: async (pool) => { await pool.end(); },
});
```

| Option     | Type                                | Default | Semantics |
| ---------- | ----------------------------------- | ------- | --------- |
| `lazy`     | `boolean`                           | `false` | `false`: resolved eagerly during bootstrap (Step 06b). `true`: skipped at bootstrap and resolved on first import. |
| `timeout`  | non-negative integer (ms)           | `30000` | Maximum time to await an async factory. **`0` disables the timeout.** Invalid values throw `ALIAS_INVALID`. |
| `required` | `boolean` | `true`  | `true`: a factory failure is thrown — aborting bootstrap for eager aliases, or the importing module for lazy ones. `false`: the failure is logged once and `undefined` is memoized instead of throwing. This applies to `Config` too; a failed config factory does not abort bootstrap when `required: false`. |
| `dispose`  | `(instance) => void \| Promise<void>`| —      | Cleanup on graceful shutdown. |

Details that matter:

- **`Config` cannot return `null`/`undefined`.** That counts as an `ALIAS_FACTORY_FAILED` even
  with `required: true`; with `required: false` it is downgraded like any other failure.
- **`dispose`** runs once per resolved instance during `disposeAll()` (graceful shutdown),
  in **reverse resolution order (LIFO)**, with a **5000 ms budget per alias**. A failing or
  timed-out `dispose` is logged and does not stop the remaining disposals. Aliases that never
  resolved an instance (lazy and never imported, or failed) are never disposed.
- **Factory errors are wrapped** as `ALIAS_FACTORY_FAILED` with the declaring file as details
  and the original error as `cause` (unless the factory already threw a `KerithError`).
- Invalid options are rejected at **declaration time** with `ALIAS_INVALID`.

---

## 5. Lifecycle, precedence, and errors

### When aliases become available

1. **Step 05b — static table.** The scanner populates `key → declaring file` and installs the
   ESM `resolve` + `load` hooks. Alias specifiers in module code can already be resolved.
2. **Step 06 — dynamic imports.** Module files are evaluated; declarations register their
   factories in the alias runtime.
3. **Step 06b — eager resolution.** Every declaration with `lazy: false` (the default) is
   resolved **in parallel**. A `required: true` failure aborts bootstrap.
4. **First import / first access — lazy resolution.** `lazy: true` aliases resolve on demand,
   including from a top-level import during module evaluation.

A declaration's factory may itself `import` another alias (`database.client.ts` importing
`@config/database`); resolution is recursive and memoized. A **Binding** provider
(`Worker().bind()`, etc.) cannot depend on an alias, because Bindings execute before alias
providers are activated — use direct file imports inside binding logic.

### User aliases and conflicts

Channel prefixes are **not reserved**. If a user folder alias (e.g. `"@config/*": "./src/config/*"`)
would resolve a channel specifier to an existing physical file, Kerith reports
`ALIAS_CONFLICT`: it throws with `profile: 'ai'` and warns otherwise. For keys present in the alias
table, the **virtual alias wins** over the folder alias; other subpaths still resolve physically.

### Error codes

| Code | When |
| ---- | ---- |
| `ALIAS_INVALID` | Non-literal alias name, invalid option value, or a subpath import (`@config/app/x`). |
| `DUPLICATE_ALIAS_IDENTIFIER` | The same key is declared more than once in the same file. |
| `DUPLICATE_EXTENSION_PROVIDER` | The same key is declared in two different files. |
| `ALIAS_NOT_FOUND` | The specifier has no table entry (or the declaring file failed to load/declare). |
| `ALIAS_FACTORY_FAILED` | The factory threw/rejected, or a `Config` factory returned `null`/`undefined`. |
| `ALIAS_FACTORY_TIMEOUT` | An async factory exceeded `timeout`. Includes a cycle hint if other aliases were in flight. |
| `ALIAS_CIRCULAR` | A dependency cycle was detected (static scan or runtime guard). |
| `ALIAS_CONFLICT` | A user alias physically shadows a virtual alias (`profile: 'ai'`). |

### `ALIAS_CIRCULAR`

Cycles are detected in two places:

- **Statically, before Step 06**, by following `@prefix/name` imports between declaring files.
  The error includes the full chain and the declaring files:
  `Circular dependency detected between aliases: @client/a → @config/b → @client/a`.
- **At runtime**, if a resolution re-enters a key that is already resolving (e.g. the cycle only
  exists through dynamic imports inside factory bodies).

`timeout` also acts as a safety net: if several keys are in flight when a factory times out, the
`ALIAS_FACTORY_TIMEOUT` message includes the in-flight keys as a cycle hint.
Setting `timeout: 0` disables this bound. Static cycles and cycles caught by the runtime
re-entry guard are still detected, but a dynamic-import cycle that evades both can remain
pending indefinitely.

---

## 6. Typing

Alias imports are typed through generated declarations. Run:

```bash
npx kerith sync-types      # writes .kerith/types/aliases.d.ts + <origin>/kerith-env.d.ts
npx kerith sync-tsconfig   # also runs the above as part of setup
```

For each discovered alias, `sync-types` emits a module declaration whose default export uses:

1. an explicit entry in `KerithAliasTypes`, if you declared one:
   ```ts
   import type { Pool } from 'pg';

   declare module '@kerith/app' {
     interface KerithAliasTypes {
       'client/db': Pool;
     }
   }
   ```
2. otherwise, the factory's return type inferred by the TypeScript checker;
3. otherwise, `unknown`.

Inference is best-effort: local types, default/namespace imports, and relative imports are not
always referenceable from the generated declaration file, so those aliases fall back to
`unknown`. This is not complete typing; casts may still be necessary.

---

## 7. Production and tooling

Development (`kerith dev`) runs `sync-preload` and `sync-tsconfig` for you. Both `kerith build`
and an explicit `kerith sync-preload` generate `.kerith/alias-table.json`. For a production build:

```bash
kerith build
```

`kerith build`:

1. writes **`.kerith/alias-table.json`** — `{ version, entries: { "<prefix>/<name>": { src, dist?, deps } } }`;
2. regenerates `.kerith/preload.js`;
3. runs `tsc` (unless `--no-tsc`).

Deploy **`.kerith/alias-table.json` together with `dist/`** (and the preload file if your start
script uses `node --import ./.kerith/preload.js`). At runtime the table selects:

- the **`dist`** path when `NODE_ENV=production` or the entrypoint is inside `dist/`;
- the **`src`** path otherwise (tsx, development).

If the table is missing or was generated by a different `@kerith/core` version, production falls
back to a full static scan and warns. In development, an incremental scan uses the bootstrap
cache and re-parses only changed declaration files.

`kerith check` also validates alias-channel imports: undeclared `@prefix/name` imports and alias
cycles are blocking violations, and alias imports are excluded from module/domain boundary
checks.

---

## 8. Testing overrides

For acceptance tests, prefer running a real temporary project through the CLI — this exercises
the scanner, preload, and runtime together (see
`packages/core/tests/unit/alias-scan.test.ts` and
`packages/app/tests/runtime/alias-channel-acceptance.test.ts`).

For unit tests that need a controlled alias, reset the singleton and declare the test double
directly. These APIs are available from `@kerith/core/internal` and are **unstable**. They are for
first-party integration and tests, not application code:

```ts
import { _resetAliasRuntime, getAliasRuntime } from '@kerith/core/internal';

_resetAliasRuntime();

getAliasRuntime().declare({
  prefix: 'client',
  name: 'db',
  filePath: '/virtual/db.client.ts',
  factory: () => ({ query: async () => [] }),
  options: { lazy: false, required: true },
});

await createApp();
```

`getAliasRuntime()._reset()` clears the table, declarations, instances, and resolution order
between cases. Do not mutate a live runtime that the application already bootstrapped.

---

## 9. Reference tests

| Area | Test |
| ---- | ---- |
| Runtime options, failure policy, timeout, circular guard, dispose | `packages/core/tests/unit/alias-runtime.test.ts` |
| Static scan, duplicates, cycles, cached rescans, CLI rules | `packages/core/tests/unit/alias-scan.test.ts` |
| Eager aliases + lifecycle across the five identifiers | `packages/app/tests/runtime/alias-channel-acceptance.test.ts` |
| Lazy/eager resolution and LIFO disposal | `packages/app/tests/runtime/alias-lifecycle-acceptance.test.ts` |
| Identifier registration and option forwarding | `packages/identifiers/tests/infrastructure-alias.test.ts` |
| Generic factory signatures (sync + async) | `packages/identifiers/tests/infrastructure-alias-types.test.ts` |
| Generated type declarations and `sync-types` inference | `packages/core/tests/unit/cli-sync-types.test.ts` |
| Preload/table production flow | `packages/core/tests/unit/preload-alias-table.test.ts`, `packages/core/tests/unit/alias-table.test.ts` |
