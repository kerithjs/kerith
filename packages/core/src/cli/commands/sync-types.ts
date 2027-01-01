import { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import type { KerithConfig } from '../../config/kerith-config.types.js';
import { scanAliasDeclarations } from '../../bootstrap/alias-scan.js';
import { scanFromConfig } from '../../bootstrap/scanner.js';
import { readIndexExports } from '../lib/index-exports-reader.js';
import { loadConfig } from '../../core/config.js';
import { createLogger, defaultLogHandler } from '../../core/logger.js';

const GENERATED_REFERENCE_MARKER = '// Kerith sync-types reference';

const ALIAS_IDENTIFIER_BY_PREFIX: Record<string, string> = {
  adapter: 'Adapter',
  client: 'Client',
  config: 'Config',
  provider: 'Provider',
  store: 'Store',
};

function writeIfChanged(filePath: string, content: string): void {
  if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') === content) {
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function getLeftmostIdentifier(name: ts.EntityName): ts.Identifier {
  let current: ts.EntityName = name;
  while (ts.isQualifiedName(current)) current = current.left;
  return current;
}

/**
 * Returns the set of type names that remain valid inside the generated
 * declaration file: globals (Date, Map, NodeJS, …) and non-aliased ambient
 * names. Imported aliases and names declared in the declaring source file are
 * excluded because they are not in scope in `.kerith/types/aliases.d.ts`.
 */
function collectSafeTypeNames(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
): Set<string> {
  const safeNames = new Set<string>();
  const scopeFlags =
    ts.SymbolFlags.Type | ts.SymbolFlags.Namespace | ts.SymbolFlags.ValueModule;
  for (const symbol of checker.getSymbolsInScope(sourceFile, scopeFlags)) {
    if (symbol.flags & ts.SymbolFlags.Alias) continue;
    const declarations = symbol.getDeclarations();
    if (declarations?.some((declaration) => declaration.getSourceFile() === sourceFile)) {
      continue;
    }
    safeNames.add(symbol.getName());
  }
  return safeNames;
}

/**
 * Relative imports cannot be reused verbatim: `import("./x")` inside the
 * generated declaration would resolve relative to `.kerith/types/`.
 */
function isBareModuleSpecifier(moduleSpecifier: string): boolean {
  return (
    !moduleSpecifier.startsWith('.') &&
    !moduleSpecifier.startsWith('/') &&
    !moduleSpecifier.startsWith('#')
  );
}

/**
 * Prints a type node as text that is valid in the generated declaration file.
 * Imported named types become `import("module").Name`; globals are kept as-is.
 * Returns `undefined` when the type references something that would not be in
 * scope there (default imports, local types, namespaces, …), so the caller can
 * fall back to `unknown` instead of emitting a broken declaration.
 */
function printFactoryType(
  typeNode: ts.TypeNode,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
): string | undefined {
  const importedTypes = new Map<string, { moduleSpecifier: string; importedName: string }>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue;
    }
    // Relative imports cannot be reused verbatim: `import("./x")` inside the
    // generated declaration would resolve relative to `.kerith/types/`.
    if (!isBareModuleSpecifier(statement.moduleSpecifier.text)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      importedTypes.set(element.name.text, {
        moduleSpecifier: statement.moduleSpecifier.text,
        importedName: element.propertyName?.text ?? element.name.text,
      });
    }
  }

  const safeNames = collectSafeTypeNames(sourceFile, checker);
  let unsupported = false;

  const transformed = ts.transform(typeNode, [
    (context) => {
      const visit = (node: ts.Node): ts.Node => {
        if (ts.isTypeReferenceNode(node)) {
          if (ts.isIdentifier(node.typeName)) {
            const imported = importedTypes.get(node.typeName.text);
            if (imported) {
              return ts.factory.createImportTypeNode(
                ts.factory.createLiteralTypeNode(
                  ts.factory.createStringLiteral(imported.moduleSpecifier),
                ),
                undefined,
                ts.factory.createIdentifier(imported.importedName),
                node.typeArguments,
                false,
              );
            }
          }
          if (!safeNames.has(getLeftmostIdentifier(node.typeName).text)) {
            unsupported = true;
          }
        }
        if (ts.isTypeQueryNode(node)) {
          if (ts.isIdentifier(node.exprName)) {
            const imported = importedTypes.get(node.exprName.text);
            if (imported) {
              return ts.factory.createImportTypeNode(
                ts.factory.createLiteralTypeNode(
                  ts.factory.createStringLiteral(imported.moduleSpecifier),
                ),
                undefined,
                ts.factory.createIdentifier(imported.importedName),
                undefined,
                true,
              );
            }
          }
          if (
            (ts.isIdentifier(node.exprName) || ts.isQualifiedName(node.exprName)) &&
            !safeNames.has(getLeftmostIdentifier(node.exprName).text)
          ) {
            unsupported = true;
          }
        }
        return ts.visitEachChild(node, visit, context);
      };
      return (node) => ts.visitNode(node, visit) as ts.TypeNode;
    },
  ]);
  try {
    if (unsupported) return undefined;
    return ts
      .createPrinter({ removeComments: true })
      .printNode(ts.EmitHint.Unspecified, transformed.transformed[0], sourceFile);
  } finally {
    transformed.dispose();
  }
}

function inferFactoryReturnTypes(
  cwd: string,
  entries: Array<{ key: string; prefix: string; name: string; filePath: string }>,
  warn?: (message: string) => void,
): { inferred: Map<string, string>; hasKerithApp: boolean } {
  const tsconfigPath = path.join(cwd, 'tsconfig.json');
  const entryPaths = entries.map(({ filePath }) =>
    filePath.startsWith('file:') ? fileURLToPath(filePath) : path.resolve(filePath),
  );
  let rootNames = entryPaths;
  let compilerOptions: ts.CompilerOptions = {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.Latest,
    strict: true,
    skipLibCheck: true,
  };

  if (fs.existsSync(tsconfigPath)) {
    const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
    if (configFile.error) {
      warn?.(
        `Could not read tsconfig.json for alias type inference: ${ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n')}`,
      );
    } else {
      const parsed = ts.parseJsonConfigFileContent(
        configFile.config,
        ts.sys,
        path.dirname(tsconfigPath),
      );
      for (const error of parsed.errors) {
        warn?.(
          `Could not fully parse tsconfig.json for alias type inference: ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}`,
        );
      }
      rootNames = [...new Set([...parsed.fileNames, ...entryPaths])];
      compilerOptions = parsed.options;
    }
  }

  if (rootNames.length === 0) {
    const hasKerithApp = Boolean(
      ts.resolveModuleName(
        '@kerith/app',
        path.join(cwd, '__kerith_sync_types__.ts'),
        compilerOptions,
        ts.sys,
      ).resolvedModule,
    );
    return { inferred: new Map(), hasKerithApp };
  }

  const program = ts.createProgram(rootNames, compilerOptions);
  const checker = program.getTypeChecker();
  const inferred = new Map<string, string>();
  const entriesByFile = new Map<string, typeof entries>();

  const hasKerithApp =
    checker
      .getAmbientModules()
      .some((moduleSymbol) => moduleSymbol.name.replace(/^['"]|['"]$/g, '') === '@kerith/app') ||
    Boolean(
      ts.resolveModuleName(
        '@kerith/app',
        path.join(cwd, '__kerith_sync_types__.ts'),
        compilerOptions,
        ts.sys,
      ).resolvedModule,
    );

  for (const entry of entries) {
    const absolutePath = entry.filePath.startsWith('file:')
      ? fileURLToPath(entry.filePath)
      : path.resolve(entry.filePath);
    const fileEntries = entriesByFile.get(absolutePath) ?? [];
    fileEntries.push(entry);
    entriesByFile.set(absolutePath, fileEntries);
  }

  for (const [filePath, fileEntries] of entriesByFile) {
    const sourceFile = program.getSourceFile(filePath);
    if (!sourceFile) {
      warn?.(`Could not load alias declaration source for type inference: ${filePath}`);
      continue;
    }

    const pending = new Map(
      fileEntries.map((entry) => [
        `${entry.prefix}/${entry.name}`,
        { ...entry, callee: ALIAS_IDENTIFIER_BY_PREFIX[entry.prefix] },
      ]),
    );

    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.arguments.length >= 2
      ) {
        const callee = node.expression.text;
        const nameArgument = node.arguments[0];
        const factory = node.arguments[1];
        if (ts.isStringLiteralLike(nameArgument)) {
          for (const [key, entry] of pending) {
            if (entry.callee !== callee || entry.name !== nameArgument.text) continue;

            try {
              const factoryType = checker.getTypeAtLocation(factory);
              const signature = factoryType.getCallSignatures()[0];
              if (!signature) continue;
              const returnType = signature.getReturnType();
              const awaitedType = checker.getAwaitedType(returnType) ?? returnType;
              if (awaitedType.flags & ts.TypeFlags.Any) {
                warn?.(`Factory for "@${key}" returns any; using unknown instead.`);
                pending.delete(key);
                inferred.set(key, 'unknown');
                continue;
              }
              const typeNode = checker.typeToTypeNode(
                awaitedType,
                undefined,
                ts.NodeBuilderFlags.NoTruncation |
                  ts.NodeBuilderFlags.UseAliasDefinedOutsideCurrentScope,
              );
              const printed = typeNode
                ? printFactoryType(typeNode, sourceFile, checker)
                : undefined;
              if (printed) {
                inferred.set(key, printed);
              } else {
                warn?.(
                  `Could not safely reference the inferred type for "@${key}" from the generated declaration; using unknown.`,
                );
                inferred.set(key, 'unknown');
              }
              pending.delete(key);
            } catch (error) {
              warn?.(
                `Could not infer alias type for "@${key}": ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
    for (const key of pending.keys()) {
      warn?.(`Could not find a typed factory for "@${key}" in ${filePath}; using unknown.`);
    }
  }

  return { inferred, hasKerithApp };
}

function ensureSourceReference(sourceDir: string, generatedFiles: string[]): void {
  const referenceFile = path.join(sourceDir, 'kerith-env.d.ts');
  const referenceBlock = [
    ...generatedFiles.map(
      (file) => `/// <reference path="${path.relative(sourceDir, file).replace(/\\/g, '/')}" />`,
    ),
    GENERATED_REFERENCE_MARKER,
  ].join('\n');

  fs.mkdirSync(sourceDir, { recursive: true });
  if (!fs.existsSync(referenceFile)) {
    writeIfChanged(referenceFile, `${referenceBlock}\n`);
    return;
  }

  const existing = fs.readFileSync(referenceFile, 'utf8');
  if (existing.includes(referenceBlock)) return;

  if (existing.includes(GENERATED_REFERENCE_MARKER)) {
    const updated = existing.replace(
      /^(?:\/\/\/ <reference path="[^"]+" \/>\n)+\/\/ Kerith sync-types reference$/m,
      referenceBlock,
    );
    if (updated === existing) {
      throw new Error(
        `Cannot update generated TypeScript reference at ${referenceFile}; its generated marker is malformed.`,
      );
    }
    writeIfChanged(referenceFile, updated);
    return;
  }

  const separator = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  writeIfChanged(
    referenceFile,
    `${existing}${separator}\n${referenceBlock}\n`,
  );
}

function checkTsconfigIncludesReference(
  cwd: string,
  referenceFile: string,
  warn?: (message: string) => void,
): void {
  const tsconfigPath = path.join(cwd, 'tsconfig.json');
  if (!fs.existsSync(tsconfigPath)) return;

  const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  if (configFile.error) return;

  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(tsconfigPath),
  );
  if (parsed.errors.length > 0) return;

  const normalizedRef = path.resolve(referenceFile);
  const isIncluded = parsed.fileNames.some((file) => path.resolve(file) === normalizedRef);
  if (!isIncluded) {
    const relRef = path.relative(cwd, normalizedRef).replace(/\\/g, '/');
    warn?.(
      `tsconfig.json does not include "${relRef}". Add it to "include" or "files" so generated Kerith types take effect.`,
    );
  }
}

function collectGeneratedReferenceFiles(cwd: string, currentFile: string): string[] {
  const aliasesFile = path.join(cwd, '.kerith', 'types', 'aliases.d.ts');
  const modulesFile = path.join(cwd, '.kerith', 'types', 'modules.d.ts');
  const files: string[] = [];
  if (currentFile === aliasesFile || fs.existsSync(aliasesFile)) {
    files.push(aliasesFile);
  }
  if (currentFile === modulesFile || fs.existsSync(modulesFile)) {
    files.push(modulesFile);
  }
  return files;
}

export async function generateAliasTypes(
  config: KerithConfig,
  cwd: string,
  options?: { warn?: (message: string) => void },
): Promise<number> {
  const sourceDir = path.resolve(cwd, config.origin ?? 'src');
  const scan = await scanAliasDeclarations({ originPath: sourceDir });
  const aliases = [...scan.entries].sort((a, b) => a.key.localeCompare(b.key));
  const { inferred, hasKerithApp } = inferFactoryReturnTypes(cwd, aliases, options?.warn);
  const declarations = aliases.map(({ key }) => {
    const inferredType = inferred.get(key) ?? 'unknown';
    // `Record<key, infer T>` is safe even when `KerithAliasTypes` does not
    // declare this key (a bare `KerithAliasTypes[key]` would raise TS2538).
    const aliasType = hasKerithApp
      ? `type AliasType = KerithAliasTypes extends Record<${JSON.stringify(key)}, infer Explicit>\n` +
        `    ? Explicit\n` +
        `    : ${inferredType};\n`
      : `type AliasType = ${inferredType};\n`;
    return (
      `declare module ${JSON.stringify(`@${key}`)} {\n` +
      (hasKerithApp ? `  import type { KerithAliasTypes } from '@kerith/app';\n` : '') +
      `  ${aliasType}` +
      `  const alias: AliasType;\n` +
      `  export default alias;\n` +
      `}`
    );
  });
  const aliasesFile = path.join(cwd, '.kerith', 'types', 'aliases.d.ts');
  const content = [
    '// Generated by kerith sync-types. Do not edit.',
    '',
    ...declarations,
    '',
  ].join('\n');

  writeIfChanged(aliasesFile, content);
  ensureSourceReference(sourceDir, collectGeneratedReferenceFiles(cwd, aliasesFile));
  checkTsconfigIncludesReference(cwd, path.join(sourceDir, 'kerith-env.d.ts'), options?.warn);
  return aliases.length;
}

function formatExportsUnion(exportsSet: Set<string>): string {
  if (exportsSet.size === 0) return 'never';
  return [...exportsSet]
    .sort((a, b) => a.localeCompare(b))
    .map((symbol) => JSON.stringify(symbol))
    .join(' | ');
}

export async function generateModuleTypes(
  config: KerithConfig,
  cwd: string,
  options?: { warn?: (message: string) => void },
): Promise<{ modules: number; domains: number }> {
  const sourceDir = path.resolve(cwd, config.origin ?? 'src');
  const effectiveConfig: KerithConfig =
    config.origin || config.modules ? config : { ...config, origin: 'src' };
  const scan = await scanFromConfig(effectiveConfig, cwd);

  const moduleExports = new Map<string, Set<string>>();
  const domainExports = new Map<string, Set<string>>();

  for (const domain of scan.domains) {
    if (!domainExports.has(domain.name)) {
      domainExports.set(domain.name, new Set<string>());
    }
  }

  for (const mod of scan.modules) {
    const { namedExports } = fs.existsSync(mod.indexPath)
      ? readIndexExports(mod.indexPath)
      : { namedExports: [] };

    let modSet = moduleExports.get(mod.name);
    if (!modSet) {
      modSet = new Set<string>();
      moduleExports.set(mod.name, modSet);
    }
    for (const sym of namedExports) {
      modSet.add(sym);
    }

    if (mod.domain) {
      let domSet = domainExports.get(mod.domain);
      if (!domSet) {
        domSet = new Set<string>();
        domainExports.set(mod.domain, domSet);
      }
      for (const sym of namedExports) {
        domSet.add(sym);
      }
    }
  }

  const sortedModuleNames = [...moduleExports.keys()].sort((a, b) => a.localeCompare(b));
  const sortedDomainNames = [...domainExports.keys()].sort((a, b) => a.localeCompare(b));

  const moduleLines = sortedModuleNames.map(
    (name) => `    ${JSON.stringify(name)}: ${formatExportsUnion(moduleExports.get(name)!)};`,
  );
  const domainLines = sortedDomainNames.map(
    (name) => `    ${JSON.stringify(name)}: ${formatExportsUnion(domainExports.get(name)!)};`,
  );

  const modulesFile = path.join(cwd, '.kerith', 'types', 'modules.d.ts');
  const content = [
    '// Generated by kerith sync-types. Do not edit.',
    `import '@kerith/core';`,
    '',
    `declare module '@kerith/core' {`,
    '  interface KerithModules {',
    ...moduleLines,
    '  }',
    '  interface KerithDomains {',
    ...domainLines,
    '  }',
    '}',
    '',
  ].join('\n');

  writeIfChanged(modulesFile, content);
  ensureSourceReference(sourceDir, collectGeneratedReferenceFiles(cwd, modulesFile));
  checkTsconfigIncludesReference(cwd, path.join(sourceDir, 'kerith-env.d.ts'), options?.warn);

  return {
    modules: sortedModuleNames.length,
    domains: sortedDomainNames.length,
  };
}

export async function runSyncTypes(
  logger: any,
  cwd: string = process.cwd(),
  silent: boolean = false,
  config?: KerithConfig,
): Promise<void> {
  const resolvedConfig = config ?? (await loadConfig());
  const warn = (message: string) => logger.warn(message, { _module: 'alias' });
  const aliasCount = await generateAliasTypes(resolvedConfig, cwd, { warn });
  const moduleCounts = await generateModuleTypes(resolvedConfig, cwd, { warn });
  if (!silent) {
    logger.info(
      `✔ TypeScript declarations updated — ${aliasCount} alias(es), ${moduleCounts.modules} module(s), ${moduleCounts.domains} domain(s)`,
      { _module: 'alias' },
    );
  }
}

export function syncTypesCommand(): Command {
  return new Command('sync-types')
    .description('Generate TypeScript declarations for Kerith alias-channel imports')
    .option('--silent', 'Suppress output', false)
    .action(async (options: { silent: boolean }) => {
      const logger = createLogger(defaultLogHandler, 'info', 'alias');
      try {
        await runSyncTypes(logger, process.cwd(), options.silent);
      } catch (error) {
        logger.error(
          `Error synchronizing TypeScript alias declarations: ${error instanceof Error ? error.message : String(error)}`,
          { _module: 'alias' },
        );
        process.exit(1);
      }
    });
}
