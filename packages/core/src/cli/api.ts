/** @public Command for scaffolding a Kerith project. */
export { initCommand } from './commands/init.js';
/**
 * Internal directory guard shared with the project generator.
 * @beta
 * @unstable
 */
export { validateDirectoryGuard } from './commands/init.js';
/**
 * Project file generator used by the first-party create-kerith package.
 * @beta
 * @unstable
 */
export { generateProjectStructure } from './commands/init.js';
