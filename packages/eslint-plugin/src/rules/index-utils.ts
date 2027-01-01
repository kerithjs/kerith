export function isArchitectureIndex(filename: string): boolean {
  return /[/\\]index\.(?:ts|tsx|js|jsx|mts|mjs)$/.test(filename);
}

export function isSharedPath(filename: string): boolean {
  return filename.split(/[/\\]/).some((segment) => segment === 'shared' || segment === '_shared');
}
