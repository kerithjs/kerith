#!/usr/bin/env node
import { Command } from 'commander'
import { createModuleCommand } from './commands/create-module.js'
import { createDomainCommand } from './commands/create-domain.js'
import { createSubModuleCommand } from './commands/create-submodule.js'
import { createSharedCommand } from './commands/create-shared.js'
import { syncTsconfigCommand } from './commands/sync-tsconfig.js'
import { syncTypesCommand } from './commands/sync-types.js'
import { checkCommand } from './commands/check.js'
import { devCommand } from './commands/dev.js'
import { syncPreloadCommand } from './commands/sync-preload.js'
import { cleanCommand } from './commands/clean.js'
import { initCommand } from './commands/init.js'
import { generateCommand } from './commands/generate.js'
import { buildCommand } from './commands/build.js'

import { createDiagnostic } from '../core/diagnostic.js';
import { KerithError } from '../core/errors.js';
import { resolveLogLevel } from '../core/logger.js';
import { createCliReporter } from './lib/cli-reporter.js';
import fs from 'node:fs';

const pkgPath = new URL('../../package.json', import.meta.url);
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

const program = new Command()
program
  .name('kerith')
  .description('Kerith CLI')
  .version(pkg.version)
  .addCommand(initCommand())
  .addCommand(generateCommand())
  .addCommand(createModuleCommand())
  .addCommand(createDomainCommand())
  .addCommand(createSubModuleCommand())
  .addCommand(createSharedCommand())
  .addCommand(syncTsconfigCommand())
  .addCommand(syncTypesCommand())
  .addCommand(checkCommand())
  .addCommand(devCommand())
  .addCommand(syncPreloadCommand())
  .addCommand(buildCommand())
  .addCommand(cleanCommand())
  .exitOverride();

const reporter = createCliReporter();
const isDebug = resolveLogLevel() === 'debug';

try {
  await program.parseAsync();
} catch (err: any) {
  if (err.name === 'CommanderError') {
    // Version and help are handled by Commander internally (they print and then throw)
    if (err.code === 'commander.helpDisplayed' || err.code === 'commander.help' || err.code === 'commander.version') {
      process.exit(0);
    }
    // Validation errors (missing args, etc.) should just show the message
    reporter.stderr(err.message);
    process.exit(err.exitCode || 1);
  }

  if (err instanceof KerithError) {
    const diag = err.diagnostic ?? createDiagnostic({
      code: err.code,
      message: err.message,
      hint: err.details,
    });
    reporter.diagnostic(diag, { debug: isDebug, stack: err.stack });
    process.exit(typeof (err as any).exitCode === 'number' ? (err as any).exitCode : 1);
  }

  // Custom or unexpected errors
  if (err.message && err.message.includes('\nError:')) {
    reporter.stderr(err.message);
  } else {
    reporter.stderr(`\n${err.message || 'An unknown error occurred'}\n`);
  }
  if (isDebug && err.stack) {
    reporter.stderr(err.stack);
  }
  process.exit(typeof err.exitCode === 'number' ? err.exitCode : 1);
}
