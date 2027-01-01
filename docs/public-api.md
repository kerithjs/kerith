# Public API and entrypoints

The package has four typed entrypoints and one side-effect entrypoint. The versioned API
reports under `packages/core/etc/` are generated from their declaration files and checked
during `@kerith/core` builds. Update those reports intentionally when changing an exported
signature.

## `@kerith/core`

The package root is the stable application API: identifiers, `createApp()`, configuration,
diagnostics and errors, logging, aliases, preload state, and the documented application types.
Exports tagged `@unstable` are excluded from compatibility guarantees.

## `@kerith/core/extension`

Stable extension contract for registering alias providers, middleware resolvers, schedule
providers, binding providers, and identifier metadata. The corresponding provider and metadata
types are exported here. Registry-inspection getters and reset helpers are not part of this
entrypoint. `assertValidIdentifierName()` is exported only as an unstable first-party helper.

## `@kerith/core/cli`

`initCommand()` is the supported command integration. `validateDirectoryGuard()` and
`generateProjectStructure()` are first-party scaffolding helpers tagged `@unstable`; they are
used by `create-kerith` and may change without a compatibility guarantee.

## `@kerith/core/internal`

This entrypoint is reserved for first-party ecosystem packages and tests. Every export is
unstable; consumers should prefer the root or `/extension` entrypoints. `getRegistry()` remains
available here for advanced introspection, but application code should use `kerith.registry`
from the `createApp()` result.

The first-party `@kerith/app`, `@kerith/identifiers`, and `@kerith/eslint-plugin` packages use this
surface for runtime bridging, caller-file discovery, alias resolution, and shared severity/config
logic. `@kerith/testing` does not depend on it. Tests use it only for state reset and inspection.

## `@kerith/core/preload-hook`

Side-effect entrypoint loaded by Node's `--import` flag. It is not a callable API and is not
covered by the typed API reports.
