# @kerith/eslint

The official ESLint plugin for the **Kerith** framework. It provides static analysis rules to enforce architectural boundaries and strict dependency graphs synchronously within your IDE, ensuring that your modules remain clean, encapsulated, and fully decoupled during development.

## 📦 Installation

Ensure you have ESLint installed, then add the plugin:

```sh
npm install --save-dev eslint @kerith/eslint-plugin
```

## 🚀 Usage (Flat Config)

Kerith fully supports ESLint's modern `Flat Config` (`eslint.config.js`). Simply import the plugin and use the pre-configured `recommended` set:

```javascript
import KerithPlugin, { createRecommendedConfig } from '@kerith/eslint-plugin';

export default [
  // Your other configurations...
  
  // Apply Kerith's policy overrides from kerith.config as well as its defaults:
  await createRecommendedConfig(),
];
```

`createRecommendedConfig()` reads `rules.<CODE>` from the project `kerith.config` and applies policy overrides to the matching ESLint rules. Use `KerithPlugin.configs.recommended` instead when you want the table defaults without loading project configuration.

Alternatively, you can manually cherry-pick and configure specific rules:

```javascript
import KerithPlugin from '@kerith/eslint-plugin';

export default [
  {
    plugins: {
      kerith: KerithPlugin
    },
    rules: {
      'kerith/no-private-imports': 'error',
      'kerith/no-undeclared-imports': 'warn'
    }
  }
];
```

## 🛠️ Rules

This plugin provides two foundational architectural guards:

| Rule | Description | Recommended |
|------|-------------|-------------|
| **`kerith/no-private-imports`** | Forbids importing private internals of other modules (e.g., `@modules/auth/auth.service`). Forces consumers to only import from the cross-module public entrypoint (`@modules/auth`). | ❌ `error` |
| **`kerith/no-undeclared-imports`** | Ensures a module declares its dependency in `imports[]` and that imported named symbols are declared in the target module's `exports[]` contract. | ⚠️ `warn` |
| **`kerith/no-own-domain-facade-imports`** | Warns when a module declares or imports its own domain facade. | ⚠️ `warn` |
| **`kerith/no-index-hygiene`** | Enforces the module index contract: exports must be named, listed in `exports[]`, and every declared export must exist in the index. | ❌ `error` |
| **`kerith/no-module-non-literal-options`** | Requires literal string arrays for `Module()` and `Domain()` options in index files. | ⚠️ `warn` |
| **`kerith/no-export-default`** | Forbids default exports from architecture index files. | ❌ `error` |
| **`kerith/no-export-star`** | Forbids `export *` from architecture index files. | ❌ `error` |
| **`kerith/no-index-business-logic`** | Keeps declarations and executable code out of module, domain, and submodule indexes. | ⚠️ `warn` |
| **`kerith/no-undeclared-shared`** | Detects imports from `@shared` that are not declared in `Module({ shared: ['@shared'] })`. | ⚠️ `warn` |
| **`kerith/no-shared-scope-violation`** | Prevents accessing domain-scoped shared modules from outside the domain (e.g., importing `@billing/shared` from the `users` domain). | ❌ `error` |
| **`kerith/no-domain-boundary-violations`** | Enforces that modules do not import across domain boundaries directly. | ❌ `error` |
| **`kerith/no-relative-boundary-violations`** | Detects relative imports that cross module/submodule boundaries. | ❌ `error` |

## 📄 License

MIT License © 2026 Vlynk Studios & Keiver-dev.
