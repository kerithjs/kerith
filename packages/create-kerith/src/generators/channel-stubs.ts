/**
 * generators/channel-stubs.ts
 *
 * Generates stub files for each selected channel type.
 * One function per channel so each can be tested in isolation.
 *
 * Channels: alias | middleware | cron | worker | gateway
 */

export type ChannelType = 'alias' | 'middleware' | 'cron' | 'worker' | 'gateway';

export interface ChannelStubOptions {
  projectName: string;
  language: 'ts' | 'js';
  channels: ChannelType[];
  redis: boolean;
  socketio: boolean;
}

/**
 * Produces a partial file map with stub source files for every
 * channel listed in `options.channels`.
 */
export function generateChannelStubs(
  options: ChannelStubOptions,
): Record<string, string> {
  const files: Record<string, string> = {};
  const ext = options.language;

  // Channel declarations live in `src/infrastructure/`. Alias declarations use
  // the scanner's file convention (`*.config.ts`); the rest use a channel suffix
  // (`*.middleware.ts`, `*.cron.ts`, ...) purely for readability.
  // `server.ts` imports them before `createApp()` so every identifier registers.
  if (options.channels.includes('alias')) {
    files[`src/infrastructure/app.config.${ext}`] = aliasStub(options.projectName);
  }
  if (options.channels.includes('middleware')) {
    files[`src/infrastructure/logger.middleware.${ext}`] = middlewareStub(options.projectName, options.language);
  }
  if (options.channels.includes('cron')) {
    files[`src/infrastructure/daily-cleanup.cron.${ext}`] = cronStub(options.projectName);
  }
  if (options.channels.includes('worker')) {
    files[`src/infrastructure/process-image.worker.${ext}`] = workerStub(options.projectName, options.redis);
  }
  if (options.channels.includes('gateway')) {
    files[`src/infrastructure/chat.gateway.${ext}`] = gatewayStub(options.projectName, options.socketio);
  }

  return files;
}

// ---------------------------------------------------------------------------
// Per-channel helpers (exported for unit testing)
// ---------------------------------------------------------------------------

export function aliasStub(projectName: string): string {
  return `import { Config } from '@kerith/identifiers';

// File name + Config('app') -> importable as @config/app.
// The alias module's default export is the value returned by this factory.
Config('app', () => ({
  name: ${JSON.stringify(projectName)},
}));
`;
}

export function middlewareStub(_projectName: string, language: 'ts' | 'js' = 'ts'): string {
  const nextCall = language === 'ts' ? '(next as Function)();' : 'next();';
  return `import { Middleware } from '@kerith/identifiers';

// Registers a named middleware.
// Only applies to controllers declaring it in metadata.middlewareNames
Middleware('logger', (req, res, next) => {
  console.log('Request received');
  ${nextCall}
});
`;
}

export function cronStub(_projectName: string): string {
  return `import { Cron } from '@kerith/identifiers';

// Registers a scheduled job using a cron expression.
// Note: Uses three positional arguments.
Cron('daily-cleanup', '0 2 * * *', async () => {
  console.log('Running daily cleanup...');
});
`;
}

export function workerStub(_projectName: string, redis: boolean): string {
  const optionsStr = redis ? `, { concurrency: 5 }` : ``;
  return `import { Worker } from '@kerith/identifiers';

// Registers a worker that processes background jobs.
Worker('process-image', async (job) => {
  console.log('Processing job', job);
}${optionsStr});
`;
}

export function gatewayStub(_projectName: string, socketio: boolean): string {
  const optionsStr = socketio ? `, { namespace: '/chat' }` : ``;
  return `import { Gateway } from '@kerith/identifiers';

// Registers a Gateway for real-time communication.
Gateway('chat', (socket) => {
  console.log('New connection');
}${optionsStr});
`;
}
