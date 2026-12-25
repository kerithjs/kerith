import { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import pc from 'picocolors';
import { KerithError } from '../../core/errors.js';
import { loadKerithConfig } from '../../config/kerith-config.js';

function resolveEffectiveOriginRoot(cwd: string, config: { origin?: string; modules?: string }): string {
  if (config.origin) {
    return path.resolve(cwd, config.origin);
  }
  if (config.modules) {
    const modulesBase = config.modules.split('*')[0].replace(/\/$/, '');
    return path.resolve(cwd, path.dirname(modulesBase) || modulesBase);
  }
  return path.resolve(cwd, 'src');
}

export function createSharedCommand() {
  return new Command('create-shared')
    .description('Creates a _shared folder inside an existing domain, or the global shared/ folder')
    .option('--domain <name>', 'Domain to add _shared to (creates {origin}/{domain}/_shared/)')
    .option('--global', 'Create the global shared/ folder instead')
    .option('--js', 'Force generate JavaScript (.js) files')
    .option('--ts', 'Force generate TypeScript (.ts) files')
    .action(async (options: { domain?: string; global?: boolean; js?: boolean; ts?: boolean }) => {
      const hasFlag = options.domain || options.global;
      if (!hasFlag) {
        throw new KerithError(
          'CLI_ERROR',
          pc.red('\nError: Specify --domain <name> to add _shared to a domain, or --global for the project-wide shared folder.\n'),
        );
      }

      if (options.domain && options.global) {
        throw new KerithError(
          'CLI_ERROR',
          pc.red('\nError: --domain and --global are mutually exclusive.\n'),
        );
      }

      const cwd = process.cwd();

      // Auto-detect extension if not forced
      let ext: string;
      if (options.js) {
        ext = 'js';
      } else if (options.ts) {
        ext = 'ts';
      } else {
        const hasTsConfig = fs.existsSync(path.resolve(cwd, 'tsconfig.json'));
        ext = hasTsConfig ? 'ts' : 'js';
      }

      const config = await loadKerithConfig(cwd);
      const effectiveRoot = resolveEffectiveOriginRoot(cwd, config);
      const relRoot = path.relative(cwd, effectiveRoot).replace(/\\/g, '/') || '.';

      // ── Global shared ─────────────────────────────────────────────────────────
      if (options.global) {
        const sharedDir  = path.join(effectiveRoot, 'shared');
        const relShared  = relRoot === '.' ? 'shared' : `${relRoot}/shared`;
        const indexPath  = path.join(sharedDir, `index.${ext}`);

        if (fs.existsSync(sharedDir)) {
          throw new KerithError(
            'CLI_ERROR',
            pc.red(`\nError: Global shared folder already exists at ${relShared}/.\n`),
          );
        }

        fs.mkdirSync(sharedDir, { recursive: true });

        const content =
          `// @shared — global shared resources of the project\n` +
          `// Export from here everything that modules need to share between domains.\n`;
        fs.writeFileSync(indexPath, content, 'utf-8');

        console.log(pc.green(`\n✔ Global shared created at ${relShared}/`));
        console.log(`  ${pc.cyan(`index.${ext}`)}`);
        console.log(`\nNext step: import with ${pc.cyan('@shared')}`);
        return;
      }

      // ── Domain-scoped shared ─────────────────────────────────────────────────
      const domainName = options.domain!;

      if (!/^[a-z0-9-]+$/.test(domainName)) {
        throw new KerithError(
          'CLI_ERROR',
          pc.red(`\nError: Invalid domain name "${domainName}". Domain names must be lowercase and contain only letters, numbers, or hyphens.\n`),
        );
      }

      const domainDir  = path.join(effectiveRoot, domainName);
      const relDomain  = relRoot === '.' ? domainName : `${relRoot}/${domainName}`;
      const sharedDir  = path.join(domainDir, '_shared');
      const indexPath  = path.join(sharedDir, `index.${ext}`);

      if (!fs.existsSync(domainDir)) {
        throw new KerithError(
          'CLI_ERROR',
          pc.red(
            `\nError: Domain "${domainName}" does not exist at ${relDomain}/.\n` +
            `Create it first with: ${pc.bold(`kerith create-domain ${domainName}`)}\n`,
          ),
        );
      }

      if (fs.existsSync(sharedDir)) {
        throw new KerithError(
          'CLI_ERROR',
          pc.red(`\nError: _shared already exists at ${relDomain}/_shared/.\n`),
        );
      }

      fs.mkdirSync(sharedDir, { recursive: true });

      const content =
        `// @${domainName}/shared — internal shared resources of domain ${domainName}\n` +
        `// Export from here everything that modules of this domain need to share.\n`;
      fs.writeFileSync(indexPath, content, 'utf-8');

      console.log(pc.green(`\n✔ Domain shared created at ${relDomain}/_shared/`));
      console.log(`  ${pc.cyan(`index.${ext}`)}`);
      console.log(`\nNext step: import with ${pc.cyan(`@${domainName}/shared`)}`);
    });
}
