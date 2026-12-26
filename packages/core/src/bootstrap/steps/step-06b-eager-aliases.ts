/**
 * @file bootstrap/steps/step-06b-eager-aliases.ts
 *
 * Step 06b — Eager Alias Resolution
 *
 * Resolves all alias-channel declarations whose `lazy` option is `false`
 * (the default) in parallel, using `Promise.allSettled`. This step runs strictly
 * after step 06 (dynamic imports), so every module file has already been
 * evaluated and its `Config()`, `Client()`, etc. calls have registered
 * declarations into the AliasRuntime.
 *
 * **Why no topological sort?**
 * Dependencies between factories are expressed via dynamic imports inside
 * each factory body. Node.js resolves those through the ESM graph (virtual
 * alias hooks) — there is nothing to sort at the bootstrap level.
 *
 * **`lazy: true` aliases**
 * They are skipped here entirely. If a module file imports a lazy alias at
 * top-level during step 06, the ESM virtual-alias hook resolves it on demand
 * at that point. The bootstrap does not proactively touch lazy aliases.
 * (A lazy alias can still be resolved during Step 06b if an eager factory
 * imports it — that is on-demand resolution through the ESM hook, not eager
 * bootstrap resolution.)
 *
 * **Failure policy**
 * A `required: true` alias (the default) that fails propagates immediately
 * via `Promise.all`, aborting the bootstrap. A `required: false` alias that
 * fails is downgraded inside `AliasRuntime.get()`: it emits a single
 * `log.warn` (or `console.warn` when no logger was injected) and memoizes
 * `undefined`.
 */

import { performance } from "node:perf_hooks";
import { getAliasRuntime } from "../../aliases/runtime.js";
import type { BootstrapContext } from "../context.js";

/**
 * Resolves all non-lazy alias declarations in parallel.
 * Aborts bootstrap (throws) if any required alias fails.
 */
export async function runEagerAliases(ctx: BootstrapContext): Promise<void> {
  if (ctx.config?.resolveAliases === false) {
    // Alias channel is disabled; nothing to resolve.
    return;
  }

  const { log } = ctx;
  const runtime = getAliasRuntime();

  // Collect only non-lazy declarations.
  const eagerDeclarations = Array.from(runtime.declarations.values()).filter(
    (decl) => decl.options.lazy !== true,
  );

  if (eagerDeclarations.length === 0) {
    return;
  }

  // Resolve all eager aliases in parallel and wait for every in-flight factory
  // to settle (each factory is bounded by its own timeout) so rollback never
  // races with still-running factories.
  const results = await Promise.allSettled(
    eagerDeclarations.map(async (decl) => {
      const start = performance.now();
      await runtime.get(decl.key);
      if (process.env.KERITH_PROFILE === "true" && log) {
        log.debug(
          `[perf] alias @${decl.prefix}/${decl.name} took ${Math.round(performance.now() - start)}ms`,
          { _module: "boot" },
        );
      }
    }),
  );

  const firstRejected = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (firstRejected) {
    throw firstRejected.reason;
  }
}

