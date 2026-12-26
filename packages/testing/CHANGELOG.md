# @kerith/testing Changelog

## [0.1.0-alpha.1] - Unreleased

### Added
- Initial scaffolding for the `@kerith/testing` package.

### Changed
- Updated `02-full-surface-core` and `04-error-paths/circular-dependency` fixtures to use exact `@modules/<name>` entrypoints and the `<module>/submodules/<name>/` SubModule directory layout.
- Made NITS registry snapshot comparisons deterministic in `02-full-surface.test.ts` by sorting records before assertion.
