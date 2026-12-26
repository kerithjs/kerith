import { registerMiddlewareResolver, type MiddlewareResolver } from '@kerith/core/extension'
import { getMiddlewarePlugins } from '@kerith/identifiers'

export function executeMiddlewareChannel() {
  for (const plugin of getMiddlewarePlugins()) {
    registerMiddlewareResolver({
      name: plugin.name,
      filePath: plugin.filePath,
      phase: plugin.phase,
      priority: plugin.priority,
      getHandlers: plugin.getHandlers as MiddlewareResolver['getHandlers'],
    })
  }
}
