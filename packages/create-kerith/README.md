# create-kerith

> Scaffold a new [Kerith](https://kerithjs.dev) project in seconds.

```bash
npm create kerith@alpha
# or
npx create-kerith@alpha
```

> **Note**: During the v2 alpha cycle, use the `@alpha` tag — there is no `latest` dist-tag published yet.

## Usage

```
create-kerith [project-name] [options]

Arguments:
  project-name             Name of the project (will be sanitized to a valid npm name)

Options:
  -y, --yes                Skip all prompts and use defaults
  -t, --template <type>    Project template: core | app  (default: prompted)
  -l, --language <lang>    Language: ts | js             (default: ts)
  -p, --port <number>      Server port (1–65535)         (default: 3000)
      --prefix <prefix>    Route prefix, e.g. /api       (default: none)
      --channels <list>    Comma-separated channels (app template only): alias,middleware,cron,worker,gateway
      --redis              Generate Redis connection stub (ioredis) — useful with worker/cron
      --socketio           Include Socket.io support — useful with gateway
  -o, --out-dir <dir>      Output directory              (default: ./<project-name>)
      --no-install         Skip npm install after scaffolding
  -h, --help               Display help
```

### Validation rules

| Flag           | Rule                                                                                                                                |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `project-name` | Must be a valid npm package name (lowercase, no spaces). Auto-sanitised in `--yes` mode (spaces → hyphens, uppercased → lowercase). |
| `--port`       | Must be an integer between 1 and 65535. Rejected with a clear error if invalid.                                                     |
| `--template`   | Must be `core` or `app`. Any other value exits with a non-zero code.                                                                |
| `--language`   | Must be `ts` or `js`. Any other value exits with a non-zero code.                                                                   |
| `--channels`   | Comma-separated list of implemented channels. Unknown values exit with a non-zero code. Requires `--template app`.                  |

## Templates

| Template | Description                                               |
| -------- | --------------------------------------------------------- |
| `core`   | Bare Kerith setup — router, preload hook                  |
| `app`    | Extends `core` with `@kerith/app` + `@kerith/identifiers` |

### Channels (template `app` only)

When `--template app` is used interactively, you can choose from these channel types:

| Channel      | Extra dependency added                         |
| ------------ | ---------------------------------------------- |
| `alias`      | —                                              |
| `middleware` | —                                              |
| `cron`       | `node-cron ^3.0.0`                             |
| `worker`     | `bullmq ^5.0.0`                                |
| `gateway`    | `socket.io ^4.7.5` (if Socket.io is confirmed) |

Additionally, selecting `worker` or `cron` prompts for a Redis stub (`ioredis ^5`).

Each selected channel generates one declaration file under `src/infrastructure/`, using the
same file-name convention as the channel scanner:

| Channel      | Generated file                              |
| ------------ | ------------------------------------------- |
| `alias`      | `src/infrastructure/app.config.ts`          |
| `middleware` | `src/infrastructure/logger.middleware.ts`   |
| `cron`       | `src/infrastructure/daily-cleanup.cron.ts`  |
| `worker`     | `src/infrastructure/process-image.worker.ts`|
| `gateway`    | `src/infrastructure/chat.gateway.ts`         |

`src/server.ts` imports them before `createApp()` so every identifier registers. The alias
declaration is additionally discovered by the static scanner; it does not need a `Module()` or
a synthetic `channels` module. See [`docs/concepts/alias-channels.md`](../../docs/concepts/alias-channels.md).

## How it works

`create-kerith` is intentionally thin:

1. Validates CLI flags eagerly (before any prompt).
2. Asks (or reads from flags) your project decisions.
3. Delegates skeleton generation to `@kerith/core/cli`.
4. If template is `app`, patches the result with the app layer — it does **not** run a second independent generator.
5. Writes files to disk and optionally runs `npm install`.
6. Runs `kerith sync-preload` (+ `kerith sync-tsconfig` for TypeScript, which also generates alias-channel declarations via `sync-types`) inside the new project.
