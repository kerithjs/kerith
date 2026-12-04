# Alias channel gaps — closed

> **Status: Closed.** The gaps recorded in this document have been implemented and are covered
> by tests. The current contract is documented in
> [`docs/concepts/alias-channels.md`](../concepts/alias-channels.md); this page is a brief
> implementation and test-evidence index.

## Closed gaps

| Gap | Resolution | Evidence |
| --- | --- | --- |
| Alias imports resolved to the declaring file instead of the factory value | The virtual `load` hook exports the memoized result of the alias factory as the module's default export. | [`virtual-hooks.ts`](../../packages/core/src/aliases/virtual-hooks.ts), [`alias-runtime.test.ts`](../../packages/core/tests/unit/alias-runtime.test.ts) |
| Factories were not executed and memoized | `AliasRuntime.get()` runs a factory once and shares the resolved value across imports. | [`alias-runtime.test.ts`](../../packages/core/tests/unit/alias-runtime.test.ts), [`alias-channel-acceptance.test.ts`](../../packages/app/tests/runtime/alias-channel-acceptance.test.ts) |
| `lazy`, `timeout`, `required`, and `dispose` were ignored | Options are validated and applied during eager/lazy resolution and shutdown. | [`alias-runtime.test.ts`](../../packages/core/tests/unit/alias-runtime.test.ts), [`alias-lifecycle-acceptance.test.ts`](../../packages/app/tests/runtime/alias-lifecycle-acceptance.test.ts) |
| Aliases were unavailable before their declaration file was evaluated | Static discovery builds the alias table before module evaluation; preload hooks support top-level imports. | [`alias-scan.test.ts`](../../packages/core/tests/unit/alias-scan.test.ts), [`preload-alias-table.test.ts`](../../packages/core/tests/unit/preload-alias-table.test.ts), [`alias-channel-acceptance.test.ts`](../../packages/app/tests/runtime/alias-channel-acceptance.test.ts) |
| Preload, production paths, and TypeScript declarations were not integrated | `sync-preload` and `build` generate the alias table; `sync-types` emits alias declarations and infers factory types where possible. | [`alias-table.test.ts`](../../packages/core/tests/unit/alias-table.test.ts), [`preload-alias-table.test.ts`](../../packages/core/tests/unit/preload-alias-table.test.ts), [`cli-sync-types.test.ts`](../../packages/core/tests/unit/cli-sync-types.test.ts) |
| User folder alias conflicts and precedence were undefined | `ALIAS_CONFLICT` is reported according to strict mode, and virtual channel aliases win for keys in the table. | [`preload-alias-table.test.ts`](../../packages/core/tests/unit/preload-alias-table.test.ts), [`alias-channel-acceptance.test.ts`](../../packages/app/tests/runtime/alias-channel-acceptance.test.ts) |
| Runtime lifecycle, cycles, and cache behavior lacked coverage | Tests cover static and dynamic cycles, lifecycle, cache invalidation, and the subprocess ESM-hook behavior. | [`alias-runtime.test.ts`](../../packages/core/tests/unit/alias-runtime.test.ts), [`alias-scan.test.ts`](../../packages/core/tests/unit/alias-scan.test.ts), [`alias-channel-acceptance.test.ts`](../../packages/app/tests/runtime/alias-channel-acceptance.test.ts), [`04-error-paths.test.ts`](../../packages/testing/tests/04-error-paths.test.ts) |

## Current limitations

- Static dependency scanning does not follow transitive modules or computed import specifiers.
  A nonzero factory timeout is the safety bound for dynamic cycles that evade static checks
  and the runtime re-entry guard; `timeout: 0` disables that bound.
- Type inference is best-effort. Types that cannot be referenced safely from the generated
  declaration fall back to `unknown`; explicit `KerithAliasTypes` augmentation is available.
- The scanner discovers only `Config`, `Client`, `Store`, `Provider`, and `Adapter`.
  `Vault`, `Publisher`, and `Tracer` are not in the current identifier catalog.
