// src/index.ts
import { setInfrastructureOptions } from './runtime/infrastructure-context.js'
import { registerIdentifierMetadata } from '@kerith/core/extension'
import { IDENTIFIER_CATALOG, getBindingPlugins } from '@kerith/identifiers'
import { createApp as coreCreateApp, type CreateAppOptions, type KerithApp } from '@kerith/core'

// Channel executors
import { executeMiddlewareChannel } from './runtime/middleware-channel-executor.js'
import { executeCronChannel } from './runtime/cron-executor.js'
import { executeSchedulePassthroughChannel } from './runtime/schedule-passthrough-executor.js'
import { executeWorkerChannel } from './runtime/worker-executor.js'
import { executeMessageChannel } from './runtime/message-executor.js'
import { executeStreamChannel } from './runtime/stream-executor.js'
import { executeGatewayChannel } from './runtime/gateway-executor.js'
import { executeAliasChannel } from './runtime/alias-channel-executor.js'

// Adapters
import { loadSocketIOTransport } from './adapters/socket-io.js'

// Registers the full catalog metadata into core.
for (const meta of IDENTIFIER_CATALOG) {
  registerIdentifierMetadata(meta)
}

/**
 * Options for creating a Kerith Application, extending the core options with
 * infrastructure configuration specific to the @kerith/app execution environment.
 */
export interface AppCreateAppOptions extends CreateAppOptions {
  infrastructure?: import('./adapters/redis-connection.js').InfrastructureOptions;
}

/**
 * Wraps @kerith/core's createApp to inject the channel translation hook.
 * This ensures that identifier decorators executed during dynamic imports
 * are properly mapped to core extensions right before core resolves them.
 */
export async function createApp(app: any, options: AppCreateAppOptions = {}): Promise<KerithApp> {
  const { infrastructure, ...coreOptions } = options;
  const originalHook = coreOptions._onDynamicImportsComplete;

  setInfrastructureOptions(infrastructure);

  const internalOptions: CreateAppOptions = {
    ...coreOptions,
    _onDynamicImportsComplete: async () => {
      executeAliasChannel();
      executeSchedulePassthroughChannel();
      await executeCronChannel();
      await executeWorkerChannel();
      await executeMessageChannel();
      await executeStreamChannel();
      await executeGatewayChannel();

      if (originalHook) {
        await originalHook();
      }
    },
    _onControllersImported: async () => {
      executeMiddlewareChannel();
      if (coreOptions._onControllersImported) {
        await coreOptions._onControllersImported();
      }
    }
  };

  const kerithApp = await coreCreateApp(app, internalOptions);

  // ── Gateway bridge: conecta Socket.io al servidor HTTP real recién acá,
  // que es el único punto del ciclo de vida donde el servidor existe. ──
  const originalListen = kerithApp.listen.bind(kerithApp);
  kerithApp.listen = async (server, listenOptions) => {
    const hasGateways = getBindingPlugins().some((p: any) => p.kind === 'gateway');
    if (hasGateways) {
      const transport = await loadSocketIOTransport();
      await transport.attach(server);
    }
    return originalListen(server, listenOptions);
  };

  return kerithApp;
}

// Re-export the full public surface.
// Note: our explicit createApp export above overrides the one from @kerith/core.
export * from '@kerith/core'
// @ts-expect-error -- AliasIdentifierOptions and Logger are also exported from @kerith/core
export * from '@kerith/identifiers'
export type { IdentifierCategory, IdentifierMetadata } from '@kerith/core'

/**
 * Augment this interface to provide types for `@prefix/name` alias-channel imports.
 *
 * @example
 * declare module '@kerith/app' {
 *   interface KerithAliasTypes {
 *     'client/db': Pool;
 *   }
 * }
 */
// Declaration merging requires an initially empty interface.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface KerithAliasTypes {}

// Controller decorators
export { Controller } from './decorators/controller.js';
export { Get, Post, Put, Patch, Delete } from './decorators/methods.js';
export type { RouteDefinition, AppControllerMeta, AppControllerOptions, ParamSource, ParamDefinition } from './types/routing.js';
export { KERITH_CONTROLLER, KERITH_ROUTES, KERITH_PARAMS } from './decorators/symbols.js';

// Parameter decorators
export { Body, Param, Query, Headers, Req, Res } from './decorators/params.js';
