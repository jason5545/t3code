/**
 * T3 fork: the few types the vendored modules need from files that were not vendored, copied
 * verbatim from harness-memory at the pinned commit (see VENDORED.md):
 * - `ActivationClass`, `LifecycleTrigger`, `MemoryStatus`, `MemoryType` from `src/db/schema/types.ts`
 * - `CompiledSignature` from `src/core/snapshot-types.ts`
 * - `PathRewrite`, `PathContext` from `src/core/workspace.ts`
 */

import type { PatternKind, SignatureTarget } from "./vocabulary.ts";

export type LifecycleTrigger = 'session_start' | 'before_model' | 'before_tool' | 'after_tool';

/**
 * Memory type enumeration
 */
export type MemoryType = 'policy' | 'workflow' | 'pitfall' | 'architecture_constraint' | 'decision';

/**
 * Memory status enumeration
 */
export type MemoryStatus = 'candidate' | 'active' | 'stale' | 'superseded' | 'rejected';

/**
 * Activation class - determines which activation layer handles the memory
 */
export type ActivationClass = 'baseline' | 'startup' | 'scoped' | 'event';

export interface CompiledSignature {
  tool: string;
  target: SignatureTarget;
  pattern_kind: PatternKind;
  pattern: string;
  negate: boolean;
  /** Canonical tokens for `cmd` patterns (first = program), null otherwise. */
  tokens: string[] | null;
  /** Literal program pinned by a folded `cmd` pattern (`npm`, `pnpm dlx`, `npx`): the matching segment's literal must equal it. Absent for the family words (`pm`, `bin`) and for unfolded programs (§4.6). */
  program?: string;
  /** Regex source for `glob` (minimatch.makeRe) and `regex` patterns, null otherwise. */
  regex_source: string | null;
  signature_key: string;
}

export interface PathRewrite {
  from: string;
  to: string;
}

/** `root` and every `from` / `to` use forward slashes without a trailing slash; `rewrites` is sorted longest `from` first. */
export interface PathContext {
  root: string;
  rewrites: readonly PathRewrite[];
}
