/**
 * Memory triggers as the shared spec defines them (`mcp-memory-worker/docs/memory-triggers.md`):
 * a memory declares `signatures`, `terms`, `projects` and `on_start`, and T3 matches them with
 * the vendored harness-memory engine. Pure: no I/O, so the server, the backtest and tests share it.
 */
import {
  compileSignature,
  globMatchesPath,
  matchSignature,
} from "./vendor/harness-memory/activation/signature.ts";
import {
  canonicalizeHostTool,
  pickTarget,
  toolGlobMatches,
} from "./vendor/harness-memory/activation/tool-vocabulary.ts";
import type { CompiledSignature } from "./vendor/harness-memory/core/excerpts.ts";
import type { Host, TriggerSignature } from "./vendor/harness-memory/core/vocabulary.ts";

export type { Host };

export interface SnapshotItem {
  readonly key: string;
  readonly summary: string;
  readonly importance?: string;
  readonly triggers: unknown;
}

export interface TriggerSnapshot {
  readonly version: 1;
  readonly generated_at?: string;
  readonly count?: number;
  readonly items: ReadonlyArray<SnapshotItem>;
}

export interface RejectedSignature {
  readonly index: number;
  readonly pattern: string;
  readonly code: string;
  readonly detail: string;
}

interface CompiledTerm {
  readonly term: string;
  readonly test: (text: string) => boolean;
}

export interface CompiledTrigger {
  readonly key: string;
  readonly summary: string;
  readonly rank: number;
  readonly signatures: ReadonlyArray<CompiledSignature>;
  readonly rejected: ReadonlyArray<RejectedSignature>;
  readonly terms: ReadonlyArray<CompiledTerm>;
  readonly projects: ReadonlyArray<string>;
  readonly onStart: boolean;
}

/** What made a memory fire: shown in the delivery log and the backtest. */
export type TriggerRule =
  | { readonly kind: "term"; readonly value: string }
  | { readonly kind: "signature"; readonly value: string }
  | { readonly kind: "on_start"; readonly value: string };

export interface TriggerHit {
  readonly trigger: CompiledTrigger;
  readonly rule: TriggerRule;
}

const IMPORTANCE_RANK: Readonly<Record<string, number>> = {
  critical: 0,
  important: 1,
  normal: 2,
};

// Han, kana and Hangul: the spec matches these as substrings, since they have no word breaks.
const CJK = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]/u;

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const strings = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

export function compileTerm(raw: string): CompiledTerm | null {
  const term = raw.trim();
  if (term.length < 2) return null;
  if (CJK.test(term)) {
    const folded = term.toLowerCase();
    return { term, test: (text) => text.toLowerCase().includes(folded) };
  }
  const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(term)}(?![A-Za-z0-9])`, "i");
  return { term, test: (text) => pattern.test(text) };
}

export function compileTrigger(item: SnapshotItem): CompiledTrigger {
  const triggers =
    typeof item.triggers === "object" && item.triggers !== null
      ? (item.triggers as Record<string, unknown>)
      : {};
  const signatures: CompiledSignature[] = [];
  const rejected: RejectedSignature[] = [];
  const rawSignatures = Array.isArray(triggers.signatures) ? triggers.signatures : [];
  rawSignatures.forEach((raw: unknown, index) => {
    const result = compileSignature(raw as TriggerSignature);
    if (result.ok) {
      signatures.push(result.compiled);
    } else {
      const pattern =
        typeof raw === "object" &&
        raw !== null &&
        typeof (raw as TriggerSignature).pattern === "string"
          ? (raw as TriggerSignature).pattern
          : "";
      rejected.push({ index, pattern, code: result.code, detail: result.detail });
    }
  });
  return {
    key: item.key,
    summary: item.summary,
    rank: IMPORTANCE_RANK[item.importance ?? ""] ?? 3,
    signatures,
    rejected,
    terms: strings(triggers.terms).flatMap((term) => compileTerm(term) ?? []),
    projects: strings(triggers.projects).map((project) => project.trim()),
    onStart: triggers.on_start === true,
  };
}

export function compileSnapshot(snapshot: TriggerSnapshot): ReadonlyArray<CompiledTrigger> {
  return snapshot.items
    .filter((item) => typeof item.key === "string" && typeof item.summary === "string")
    .map(compileTrigger)
    .toSorted((a, b) => a.rank - b.rank || a.key.localeCompare(b.key));
}

export function parseSnapshot(value: unknown): TriggerSnapshot | null {
  if (typeof value !== "object" || value === null) return null;
  const snapshot = value as Record<string, unknown>;
  if (snapshot.version !== 1 || !Array.isArray(snapshot.items)) return null;
  return value as TriggerSnapshot;
}

export interface ProjectContext {
  /** The git repository root of the thread's folder, or the folder itself; null in No project. */
  readonly root: string | null;
  readonly home: string;
}

/** `projects` holds folder names and `/` or `~/` path globs; none means every project. */
export function projectMatches(projects: ReadonlyArray<string>, context: ProjectContext): boolean {
  if (projects.length === 0) return true;
  const root = context.root;
  if (root === null) return false;
  const name =
    root
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) ?? "";
  return projects.some((project) => {
    if (project.startsWith("~/")) {
      return globMatchesPath(`${context.home.replace(/\/+$/, "")}/${project.slice(2)}`, root);
    }
    if (project.startsWith("/")) return globMatchesPath(project, root);
    return project === name;
  });
}

export interface ToolCall {
  readonly host: Host;
  readonly toolName: string;
  readonly input: unknown;
}

/**
 * The signatures a tool call matches, one hit per memory. A path is matched both as harness-memory
 * reads it (relative to the repository) and as written, so `~/`-free absolute globs still match.
 */
export function matchToolCall(
  triggers: ReadonlyArray<CompiledTrigger>,
  call: ToolCall,
  context: ProjectContext,
): ReadonlyArray<TriggerHit> {
  const { canonical, shellDialect } = canonicalizeHostTool(call.host, call.toolName);
  const picked = pickTarget(
    canonical,
    canonical === "bash" ? unwrapShellInput(call.input) : call.input,
    {
      dialect: shellDialect,
      ...(context.root === null ? {} : { root: context.root }),
    },
  );
  if (picked.target === null) return [];
  const raw = picked.kind === "path" ? rawPath(call.input) : null;
  const hits: TriggerHit[] = [];
  for (const trigger of triggers) {
    if (trigger.signatures.length === 0 || !projectMatches(trigger.projects, context)) continue;
    const signature = trigger.signatures.find(
      (candidate) =>
        toolGlobMatches(candidate.tool, canonical) &&
        (candidate.target === "any" || candidate.target === picked.kind) &&
        (matchSignature(candidate, picked.target!, shellDialect) ||
          (raw !== null && raw !== picked.target && matchSignature(candidate, raw, shellDialect))),
    );
    if (signature !== undefined) {
      hits.push({ trigger, rule: { kind: "signature", value: signature.signature_key } });
    }
  }
  return hits;
}

const SHELL_WRAPPER = /^\s*(?:\S*\/)?(?:ba|z|da|k)?sh\s+-(?:l?c|cl)\s+(['"])([\s\S]*)\1\s*$/;

/**
 * Codex runs every command as `/bin/zsh -lc '<script>'`. harness-memory does not unwrap a shell
 * (it strips sudo, env, time…), so the script is matched instead of the wrapper.
 */
export function unwrapShellCommand(command: string): string {
  const match = SHELL_WRAPPER.exec(command);
  if (match === null) return command;
  const [, quote, body] = match;
  return quote === "'" ? body!.replaceAll("'\\''", "'") : body!.replace(/\\(["\\$`])/g, "$1");
}

function unwrapShellInput(input: unknown): unknown {
  if (typeof input !== "object" || input === null) return input;
  const record = input as Record<string, unknown>;
  for (const key of ["command", "cmd", "script"]) {
    const value = record[key];
    if (typeof value === "string") return { ...record, [key]: unwrapShellCommand(value) };
  }
  return input;
}

function rawPath(input: unknown): string | null {
  if (typeof input !== "object" || input === null) return null;
  const record = input as Record<string, unknown>;
  for (const key of ["file_path", "path", "notebook_path", "filePath", "file"]) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return value.trim().replace(/\\/g, "/");
  }
  return null;
}

/** Terms are matched against the user's own message, never T3's instructions or handoffs. */
export function matchUserText(
  triggers: ReadonlyArray<CompiledTrigger>,
  text: string,
  context: ProjectContext,
): ReadonlyArray<TriggerHit> {
  if (text.trim() === "") return [];
  return triggers.flatMap((trigger) => {
    if (trigger.terms.length === 0 || !projectMatches(trigger.projects, context)) return [];
    const term = trigger.terms.find((candidate) => candidate.test(text));
    return term === undefined
      ? []
      : [{ trigger, rule: { kind: "term" as const, value: term.term } }];
  });
}

export function matchOnStart(
  triggers: ReadonlyArray<CompiledTrigger>,
  context: ProjectContext,
): ReadonlyArray<TriggerHit> {
  return triggers.flatMap((trigger) =>
    trigger.onStart && trigger.projects.length > 0 && projectMatches(trigger.projects, context)
      ? [{ trigger, rule: { kind: "on_start" as const, value: trigger.projects.join(", ") } }]
      : [],
  );
}

export interface DeliveryLimit {
  readonly items: number;
  readonly chars: number;
}

/** The spec's limits: per turn start, for `on_start` (counted apart), and before a tool runs. */
export const LIMITS = {
  turn: { items: 3, chars: 1500 },
  onStart: { items: 5, chars: 2000 },
  tool: { items: 3, chars: 1500 },
} as const satisfies Record<string, DeliveryLimit>;

/** The spec's `advise_repeat_hours`: a memory is not resent to the same thread within this. */
export const REPEAT_WINDOW_MS = 4 * 60 * 60 * 1000;

export const formatLine = (hit: TriggerHit) =>
  // oxlint-disable-next-line t3code/no-em-dash-copy -- the line format the shared spec (memory-triggers.md) fixes.
  `[memory] ${hit.trigger.key} — ${hit.trigger.summary}`;

/**
 * Hits in order, one per memory, leaving out what `skip` names, until the limit: a line that
 * would pass the character budget stays out and later, shorter ones may still fit.
 */
export function selectHits(
  hits: ReadonlyArray<TriggerHit>,
  limit: DeliveryLimit,
  skip: (key: string) => boolean,
): ReadonlyArray<TriggerHit> {
  const selected: TriggerHit[] = [];
  const seen = new Set<string>();
  let chars = 0;
  for (const hit of hits) {
    if (selected.length >= limit.items) break;
    if (seen.has(hit.trigger.key) || skip(hit.trigger.key)) continue;
    seen.add(hit.trigger.key);
    const length = formatLine(hit).length;
    if (chars + length > limit.chars) continue;
    chars += length;
    selected.push(hit);
  }
  return selected;
}

export const NOTE_HEADER =
  "Saved memories that may apply here (summaries only; call get_memory with the key for the full text):";

export function formatNote(hits: ReadonlyArray<TriggerHit>): string {
  return hits.length === 0 ? "" : [NOTE_HEADER, ...hits.map(formatLine)].join("\n");
}
