<div align="center">

<img src="./public/logo.svg" alt="Kerith" width="200" height="200" />

# Kerith

**A contract-driven architectural toolchain for Node.js and TypeScript.**

Define your architecture as a contract. Establish module boundaries, persistent identity, and enforceable architectural rules.

Part of the [KerithJS](https://github.com/KerithJS) ecosystem.

[![npm](https://img.shields.io/npm/v/@kerith/core?color=e4f222&label=%40kerith%2Fcore&style=flat-square)](https://www.npmjs.com/package/@kerith/core)
[![npm](https://img.shields.io/npm/v/@kerith/app?color=e4f222&label=%40kerith%2Fapp&style=flat-square)](https://www.npmjs.com/package/@kerith/app)
[![npm](https://img.shields.io/npm/v/@kerith/identifiers?color=e4f222&label=%40kerith%2Fidentifiers&style=flat-square)](https://www.npmjs.com/package/@kerith/identifiers)
[![npm](https://img.shields.io/npm/v/@kerith/eslint-plugin?color=e4f222&label=%40kerith%2Feslint-plugin&style=flat-square)](https://www.npmjs.com/package/@kerith/eslint-plugin)
[![npm](https://img.shields.io/npm/v/create-kerith?color=e4f222&label=create-kerith&style=flat-square)](https://www.npmjs.com/package/create-kerith)
[![License: MIT](https://img.shields.io/badge/license-MIT-e4f222?style=flat-square)](./LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D24.0-e4f222?style=flat-square)](https://nodejs.org/)
[![kerithjs.dev](https://img.shields.io/badge/docs-kerithjs.dev-e4f222?style=flat-square)](https://kerithjs.dev)

**Node.js ≥ 24 · TypeScript · ESM Only**

</div>

---

## Introduction

This repository contains the source code and packages that make up **Kerith**, an architectural toolchain for Node.js and TypeScript.

Developed under the KerithJS ecosystem, its packages are published independently under the `@kerith` npm scope (plus the `create-kerith` scaffolder) and maintained within a shared monorepo.

As a codebase grows, the intended architecture tends to live only in people's heads: modules reach into each other's internals, dependencies go undeclared, and boundaries erode. Kerith turns that architecture into a contract declared in code and verified statically and at bootstrap.

> `@kerith/core` requires Express 5 as a peer dependency.

---

## Core Principles

- **Contracts.** Each module and domain declares what it imports and what it exports.
- **Boundaries.** Consumers go through a single public entry point, never through internal files.
- **Identity.** NITS gives each module an identity designed to survive renames and moves.
- **Governance.** Violations are reported by `kerith check`, the runtime bootstrap, and ESLint.

---

## Packages

| Package                                             | Responsibility                                                                                     |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [`@kerith/core`](./packages/core)                   | Core engine: bootstrap, architecture discovery, NITS, and CLI.                                     |
| [`@kerith/app`](./packages/app)                     | Application layer: channel-based composition and execution (Alias, Middleware, Schedule, Binding). |
| [`@kerith/identifiers`](./packages/identifiers)     | Architectural identifier catalog, consumed by the `@kerith/app` channels.                          |
| [`@kerith/eslint-plugin`](./packages/eslint-plugin) | Static architectural enforcement through ESLint.                                                   |
| [`create-kerith`](./packages/create-kerith)         | Project scaffolding and initialization.                                                            |

`core` is the foundation. `app` and `identifiers` build on top of it, `eslint-plugin` is an optional companion, and `create-kerith` sets up new projects.

---

## Quick Start

### Option A — Scaffold a project (recommended)

The fastest way to start is `create-kerith`, an interactive CLI that generates a ready-to-run project:

```bash
npm create kerith@alpha
```

> **Note**: During the v2 alpha cycle, use the `@alpha` tag, same as `@kerith/core`. `npm create kerith` resolves to the `create-kerith` package automatically — that's an npm convention (`npm create <name>` → `create-<name>`), not a separate tool.

It asks for a project name, a template, and a language, then writes the project and installs dependencies. Two templates are available:

- **`core`** — the minimal setup: just `@kerith/core` with a `Module()`-based structure.
- **`app`** — `core` + `@kerith/app` + `@kerith/identifiers`, with optional channel stubs (`Alias`, `Middleware`, `Cron`, `Worker`, `Gateway`) selected interactively.

Non-interactive flags are also available for scripts and CI. Note the `--` separator, required by `npm create` to pass arguments through to the underlying CLI instead of to npm itself:

```bash
npm create kerith@alpha -- my-project --yes --template app --language ts --port 3000
```

Run `npm create kerith@alpha -- --help` for the full flag list (`--template`, `--language`, `--port`, `--prefix`, `--out-dir`, `--no-install`).

### Option B — Manual setup

If you'd rather wire things up yourself:

```bash
npm install @kerith/core@alpha express
```

> **Note**: During the v2 alpha cycle, please use the `@alpha` tag to install the latest pre-release versions.

```ts
// kerith.config.ts
import { defineConfig } from "@kerith/core";

export default defineConfig({
  origin: "src",
  profile: "ai", // opt in to strict runtime architecture checks
  prefix: "/api/v1",
  rules: {
    fanOutThreshold: 8, // large monolith: higher threshold
    fanInThreshold: 5, // shared remains strict
  },
  aliases: {
    "@config": "./src/config",
    "@middleware": "./src/middleware",
  },
});
```

```ts
// src/app.ts
import express from "express";
import { createApp, useLogger, useHttpLogger } from "@kerith/core";

const app = express();
const log = useLogger("app");
const httpLog = useHttpLogger({ ignore: ["/health"] });

const Kerith = await createApp(app);

log.info(`Mounted ${Kerith.routes.length} route(s)`);

const server = app.listen(3000, () => {
  log.info("Server running on http://localhost:3000");
});

Kerith.listen(server);

// Error handler — must be last
app.use(httpLog.errors());
```

Each module declares itself through its `index.ts`:

```ts
// src/modules/users/index.ts
import { Module } from "@kerith/core";

Module("users", {
  imports: ["auth"],
  exports: ["UserService"],
});

export { UserService } from "./users.service.js";
```

For the full API reference, configuration options, and CLI documentation, see [kerithjs.dev](https://kerithjs.dev).

---

## Architecture

Kerith organizes a codebase as **Domain → Module → SubModule**, inferred from the filesystem.

```
src/
├── billing/                  # Domain
│   ├── index.ts              # Domain() facade, consumed as @billing
│   ├── _shared/              # Shared code private to the domain
│   └── payments/             # Module
│       ├── index.ts          # Module() contract
│       └── submodules/
│           └── trial/        # SubModule: internal to payments
└── shared/                   # Global shared code (@shared)
```

- A **Domain** publishes a facade and isolates its modules from other domains.
- A **Module** declares its `imports`, `exports`, and `shared` dependencies.
- A **SubModule** is an internal subdivision of its parent module, not a standalone dependency.

Domains are optional: modules can also live in a flat layout. See [Concepts](./docs/concepts/README.md).

---

## Architectural Enforcement

```bash
kerith check            # static analysis, without starting the server
kerith check --max-warnings 0 # fail on any warning
```

`kerith check` detects boundary violations, undeclared imports, shared scope violations, circular dependencies, and design quality signals. Boundary rules are also validated when the application boots.

For edit-time feedback, add the ESLint plugin:

```bash
npm install --save-dev @kerith/eslint-plugin@alpha
```

```js
// eslint.config.js
import kerith from "@kerith/eslint-plugin";

export default [kerith.configs.recommended];
```

---

## Documentation

Full documentation: [kerithjs.dev](https://kerithjs.dev)

| Document                                       | Contents                                           |
| ---------------------------------------------- | -------------------------------------------------- |
| [Concepts](./docs/concepts/README.md)          | Domains, modules, submodules, and shared code      |
| [CLI](./docs/cli.md)                           | `kerith check` flags and exit behavior             |
| [Rules and errors](./docs/rules-and-errors.md) | Violation and error reference, quality rules       |
| [Guides](./docs/guides.md)                     | Shared resources, ESLint plugin, known limitations |
| [Internals](./docs/internals.md)               | Bootstrap pipeline, alias resolution, NITS         |
| [Development](./docs/development.md)           | Repository structure and testing utilities         |

---

## Development Setup

**Prerequisites:** Node.js ≥ 24.0, [pnpm](https://pnpm.io) ≥ 9

```bash
git clone https://github.com/kerithjs/kerith.git
cd kerith
pnpm install
```

### Common commands

All root scripts delegate to **Turborepo**, which respects the dependency graph, runs tasks in parallel where safe, and caches results locally in `.turbo/`.

```bash
# Build all packages (respects dependency order: core → identifiers → app, etc.)
pnpm run build

# Run all tests across the workspace
pnpm test

# Type-check all packages
pnpm run typecheck

# Lint all source and test files
pnpm run lint
pnpm run lint:fix
```

To run a command for a specific package, use `--filter`:

```bash
pnpm --filter @kerith/core test
pnpm --filter @kerith/eslint-plugin build
```

> **Turborepo cache:** The second run of any unchanged package will show `cache hit` and finish in milliseconds. To force a clean run, pass `--force` to turbo: `pnpm run build -- --force`.

---

## Contributing

Contributions, bug reports, and feature requests are welcome. Please open an issue before submitting a pull request for non-trivial changes. See [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## License

MIT — see [LICENSE](./LICENSE).

**KerithJS** is the ecosystem, **Kerith** is the product, and **[Vlynk Studios](https://github.com/vlynk-studios)** is the organization that develops and maintains it.

All packages follow [Semantic Versioning](https://semver.org/). Kerith is the evolution of [Nodulus](https://www.npmjs.com/package/@vlynk-studios/nodulus-core), which is why `@kerith/core` starts at v2.0.0; see the [CHANGELOG](./CHANGELOG.md).

---

<div align="center">

Built and maintained by **[Vlynk Studios](https://github.com/vlynk-studios)**

[npm](https://www.npmjs.com/org/kerith) · [kerithjs.dev](https://kerithjs.dev) · [github.com/KerithJS](https://github.com/KerithJS)

</div>
