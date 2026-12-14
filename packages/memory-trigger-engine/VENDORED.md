# Vendored: harness-memory trigger matcher

`src/vendor/harness-memory/` is code from [smc2315/harness-memory](https://github.com/smc2315/harness-memory), MIT (`src/vendor/harness-memory/LICENSE`, Copyright (c) 2026 smc2315), pinned at commit `5197295f25ef6e4a4817730259a9ef6b6ab24737` (0.6.0-rc.5). T3 Code (fork patch 35 in `patches.md`) uses it to match memory triggers; `src/triggers.ts` and `src/backtest.ts` are the fork's own code on top of it.

## Files

| Here                            | Upstream                                                                                 | Changes                                                                                                                                                                                                                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `activation/signature.ts`       | `src/activation/signature.ts`                                                            | Import paths end in `.ts`; `CompiledSignature` comes from `core/excerpts.ts`; minimatch is a static `import { makeRe }` instead of `createRequire(import.meta.url)("minimatch")`, because the bundled server and its single-executable build cannot require a package at run time. |
| `activation/tool-vocabulary.ts` | `src/activation/tool-vocabulary.ts`                                                      | Import paths end in `.ts`; `PathContext` comes from `core/excerpts.ts`.                                                                                                                                                                                                            |
| `core/vocabulary.ts`            | `src/core/vocabulary.ts`                                                                 | The four `db/schema/types` types come from `core/excerpts.ts`.                                                                                                                                                                                                                     |
| `core/hook-types.ts`            | `src/core/hook-types.ts`                                                                 | Import path ends in `.ts`.                                                                                                                                                                                                                                                         |
| `core/signals.ts`               | `src/core/signals.ts`                                                                    | None.                                                                                                                                                                                                                                                                              |
| `core/excerpts.ts`              | parts of `src/db/schema/types.ts`, `src/core/snapshot-types.ts`, `src/core/workspace.ts` | Only the type declarations the files above use, copied as written: `LifecycleTrigger`, `MemoryType`, `MemoryStatus`, `ActivationClass`, `CompiledSignature`, `PathRewrite`, `PathContext`.                                                                                         |

No logic was changed. The repository's formatter and linter skip `src/vendor/**` (`vite.config.ts`), and this package's `tsconfig.json` turns off `exactOptionalPropertyTypes`, which the code was not written for, so the files stay diffable against upstream.

Not taken: the ledger, SQLite, dream and extraction, the policy engine, embeddings and enforcement (confirm, soft deny, deny).

## Updating

1. Clone harness-memory, check out the new commit, and diff each upstream file in the table against the copy here, after undoing the changes the table lists (for `signature.ts`: the import lines and `loadMakeRe`).
2. Copy the new versions over, re-apply those changes, and add any newly imported types to `core/excerpts.ts`.
3. Update the commit above and in `third-party-licenses.config.json`, then run `vp test run packages/memory-trigger-engine` and `vp run check packages/memory-trigger-engine`.
