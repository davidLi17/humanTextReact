# AGENTS.md

## Project Context

This is a WXT + React browser extension project named `human-language-translator`.
The product goal is to translate hard-to-read industry language into clearer human-readable text.

Primary development branch right now: `feat/read-webpage-as-context`, tracked by
`origin/feat/read-webpage-as-context`. Confirm with `git rev-parse --abbrev-ref HEAD`
before syncing; older names such as `feat-col_reasoning-lhg` do not exist in this
repository any more (neither locally nor on `origin`).
The first commit is dated 2025-08-25 and development continued through 2026 (most
recent commits in September 2026); the project is now in a stabilization and evolution phase.

## Package Manager Policy

Use Bun as the project-level default package manager for install, dev, compile, build, and packaging.

Do not introduce npm, pnpm, or yarn workflows unless the user explicitly asks for a package-manager migration.
If lock files diverge, treat Bun as the intended source of truth and ask before deleting or regenerating lock files.

Standard commands:

```bash
bun install
bun run dev
bun run dev:firefox
bun run compile
bun run test
bun run build
bun run build:firefox
bun run zip
bun run zip:firefox
```

Notes:

- `bun run dev` starts the default WXT development workflow.
- `bun run compile` runs TypeScript without emitting files (alias: `bun run typecheck`).
- `bun run test` runs the fast test layers and then the component tests (Options, PromptQueue, SidepanelApp).
- `bun run build` creates the Chrome extension build.
- `bun run zip` creates the distributable extension archive.
- The only automated quality gates are `tsc --noEmit` and `bun test`. This repository has no ESLint, Prettier, or Biome configuration.
- The extension version lives in two places and both must be bumped together: `wxt.config.ts` (packaged manifest version) and `package.json` (zip file name). Both currently read `1.6.0`.
- Local build artifacts should stay out of git. Use `artifacts/` for local exports and keep generated zip/7z files ignored.

## Stability Phase Priorities

1. Keep the current branch synchronized with its `origin` counterpart (currently `origin/feat/read-webpage-as-context`) before starting new feature work.
2. Keep local packaged artifacts outside version control.
3. Normalize package-manager usage around Bun.
4. Keep the expected Node/Bun environment documented. Bun is pinned by `.bun-version` (1.4.0); `@types/bun` in `package.json` is `1.4.1`. These are Bun's own version numbers and are unrelated to the extension version. The Node version is still unpinned (no `engines` field, no `.nvmrc`).
5. Keep changes small and verify core extension flows after dependency, WXT, or Vite changes.

Estimated cost:

- Artifact and ignore cleanup: low, usually less than 0.5 hour.
- Bun workflow documentation and package-manager normalization: low to medium, about 0.5-1.5 hours depending on lock-file cleanup.
- Environment documentation: low, about 0.5 hour once the known-good Bun and Node versions are confirmed.
- Basic regression checklist for daily-use flows: medium, about 1-2 hours.

## Evolution Route

Focus on changes that preserve the extension's daily usability while making it easier to maintain.

Recommended order:

1. Provider abstraction: make translation providers and model settings easier to swap without touching UI code.
2. Text-processing resilience: add long-text chunking, retry, and fallback behavior around translation requests.
3. UX iteration: improve copy, history, search, keyboard flow, and state recovery where they directly affect daily use.
4. Shared logic cleanup: keep reusable logic in hooks/services/shared modules instead of scattering behavior across popup, content, and background entrypoints.
5. Release workflow: standardize versioned local exports and packaging checks.

Estimated cost:

- Provider abstraction: medium, about 0.5-1 day.
- Long-text chunking/retry/fallback: medium, about 0.5-1.5 days depending on edge cases.
- UX iteration for daily workflows: medium, about 1-2 days if scoped to the popup and translation result area.
- Shared logic cleanup: medium to high, about 1-3 days depending on how much cross-entrypoint behavior is touched.
- Release workflow hardening: low to medium, about 0.5-1 day.

## Working Rules For Agents

### Benefit queue delivery

- When the user defines a maximum-benefit feature queue, complete exactly one queued item at a time. For each item, finish verification, commit, push the current development branch, build, and update the fixed Chrome loading directory before starting the next item.
- Continue until the user's explicitly defined queue is empty. Do not add unrequested features, reorder the queue, or automatically merge the development branch into `main`.

### README and docs

- Keep `README.md` concise and user-facing: focus on what the extension does, quick setup, common shortcuts, privacy highlights, basic dev commands, and links to deeper docs.
- Put implementation details, timeout/budget numbers, legacy compatibility notes, release notes, and verification/coverage snapshots in `docs/` (or `tests/README.md`) instead of appending them to `README.md`.

### Local build delivery

- After every requested Chrome build/package, update the unpacked build in `/Users/bytedance/lhg-Project/human-language-translator-1.3.0-chrome-mv3`, the user's verified Chrome loading directory outside the repository. Keep this exact directory even when the extension version changes; do not switch delivery back to `human-language-translator-chrome` or `.output`.
- When packaging, also copy the ZIP to `/Users/bytedance/lhg-Project/`, naming it with both version and short Git commit to distinguish builds sharing a version number.
- Before replacing an existing delivery directory, preserve the previous copy in a clearly named backup; never merge new files over stale hashed chunks.
- Verify the copied files match the build, and include `BUILD_INFO.txt` in the delivery directory with source commit and build date. Disclose uncommitted source changes when present.
- Return the absolute delivery path. Reloading only updates the directory Chrome originally loaded; verify that path before telling the user a reload will install the new build.

- Prefer existing project patterns over new abstractions.
- Do not run package-manager commands with npm, pnpm, or yarn unless explicitly requested.
- Do not commit generated extension archives or local artifact folders.
- Before changing build, WXT, Vite, or package-manager configuration, explain the reason and expected impact.
- Treat daily usability as the first constraint: avoid broad rewrites unless they unlock a clear maintenance or product benefit.
