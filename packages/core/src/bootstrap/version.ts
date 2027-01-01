import fs from "node:fs";

// Helper for extracting version from package.json
const getKerithVersion = (): string => {
  const depths = [
    "../package.json",
    "../../package.json",
    "../../../package.json",
  ];
  for (const d of depths) {
    try {
      const p = new URL(d, import.meta.url);
      const packageJson: unknown = JSON.parse(fs.readFileSync(p, "utf8"));
      if (
        packageJson &&
        typeof packageJson === 'object' &&
        'version' in packageJson &&
        typeof packageJson.version === 'string'
      ) {
        return packageJson.version;
      }
    } catch (_e) {
      /* not a valid package.json path, try next */
    }
  }
  return "unknown";
};

export const KERITH_VERSION = getKerithVersion();
