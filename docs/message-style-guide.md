# Diagnostic Message Style Guide

All user-facing errors, warnings, and `kerith check` diagnostics follow these rules:

1. **Language:** Write all user-facing messages and hints in concise, direct **English**.
2. **Name concrete identifiers:** Always mention the exact module, domain, alias, export symbol, or config key involved, enclosed in double quotes (e.g. `Module "orders" imports "@billing" without declaring it in imports[].`).
3. **One problem per message:** State what failed in `message` and how to fix it in `hint` / `suggestion`. Do not concatenate unrelated errors into one sentence.
4. **Actionable hints:** Every `hint` must describe a concrete fix the developer can apply immediately (never suggest an option that violates another rule — e.g. do not suggest relative cross-module imports for homonymous modules).
5. **Locations:** Use project-relative paths formatted as `path:line:column` (1-indexed line and column) whenever AST coordinates are available.
6. **"Did you mean?" suggestions:** Use `formatDidYouMean(target, candidates)` for unknown modules, exports, config keys, and aliases when a close match exists.
7. **Canonical codes:** Error and severity codes use `UPPER_SNAKE_CASE`; `kerith check` violation types use `kebab-case`. Always derive `tier` and default `severity` from `SEVERITY_TABLE` via `createDiagnostic()`.
8. **Punctuation & tone:** Sentence case, end with a period, avoid exclamation marks and internal jargon/file paths in public messages.
9. **Rendered diagnostics:** Use the shared formatter so output consistently includes the severity/code, available location, specifier, related locations, actionable hint, and documentation link.
