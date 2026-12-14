/**
 * Runs one memory's triggers over past conversations, so the agent that writes the memory can see
 * before saving whether its signatures are valid and how often they would have fired.
 */
import {
  compileTrigger,
  matchOnStart,
  matchToolCall,
  matchUserText,
  type CompiledTrigger,
  type Host,
  type TriggerRule,
} from "./triggers.ts";

export type HistoryEvent =
  | {
      readonly kind: "user";
      readonly threadId: string;
      readonly runId: string;
      readonly runOrdinal: number;
      readonly at: string;
      readonly text: string;
    }
  | {
      readonly kind: "tool";
      readonly threadId: string;
      readonly runId: string;
      readonly runOrdinal: number;
      readonly at: string;
      readonly host: Host;
      readonly toolName: string;
      readonly input: unknown;
      /** What the call reads as in a sample: the command, path or tool name. */
      readonly label: string;
    };

export interface HistoryThread {
  readonly threadId: string;
  readonly title: string | null;
  /** The thread's repository root or folder; null in No project. */
  readonly root: string | null;
  /** Events in the order they happened. */
  readonly events: ReadonlyArray<HistoryEvent>;
}

export interface BacktestSample {
  readonly threadId: string;
  readonly title: string | null;
  readonly at: string;
  readonly rule: TriggerRule;
  readonly before: string | null;
  readonly match: string;
  readonly after: string | null;
}

export interface BacktestResult {
  readonly days: number;
  readonly signatures: ReadonlyArray<{
    readonly index: number;
    readonly pattern: string;
    readonly valid: boolean;
    readonly reason?: string;
    readonly signatureKey?: string;
  }>;
  readonly terms: ReadonlyArray<string>;
  readonly projects: ReadonlyArray<string>;
  readonly onStart: boolean;
  readonly scanned: {
    readonly threads: number;
    readonly turns: number;
    readonly userMessages: number;
    readonly toolCalls: number;
  };
  readonly hits: {
    readonly threads: number;
    readonly turns: number;
    readonly byRule: ReadonlyArray<{ readonly rule: TriggerRule; readonly turns: number }>;
  };
  readonly samples: ReadonlyArray<BacktestSample>;
  readonly warnings: ReadonlyArray<string>;
}

const SAMPLE_LIMIT = 5;
const CONTEXT_CHARS = 200;
/** A memory that would interrupt more turns than this mostly adds noise. */
const TURN_RATIO_WARNING = 0.05;
const THREAD_RATIO_WARNING = 0.2;

const clip = (text: string, around?: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= CONTEXT_CHARS) return flat;
  const start =
    around === undefined
      ? 0
      : Math.max(0, Math.min(around - CONTEXT_CHARS / 2, flat.length - CONTEXT_CHARS));
  return `${start > 0 ? "…" : ""}${flat.slice(start, start + CONTEXT_CHARS)}…`;
};

const describe = (event: HistoryEvent) =>
  event.kind === "user" ? `user: ${clip(event.text)}` : `${event.toolName}: ${clip(event.label)}`;

const ruleKey = (rule: TriggerRule) => `${rule.kind}:${rule.value}`;

export function backtest(input: {
  readonly triggers: unknown;
  readonly days: number;
  readonly threads: ReadonlyArray<HistoryThread>;
  readonly home: string;
}): BacktestResult {
  const trigger: CompiledTrigger = compileTrigger({
    key: "memory_trigger_test",
    summary: "",
    triggers: input.triggers,
  });
  const raw =
    typeof input.triggers === "object" && input.triggers !== null
      ? (input.triggers as Record<string, unknown>)
      : {};
  const rawSignatures = Array.isArray(raw.signatures) ? raw.signatures : [];
  const warnings: string[] = [];
  for (const key of Object.keys(raw)) {
    if (!["signatures", "terms", "projects", "on_start"].includes(key)) {
      warnings.push(`Unknown key "${key}": memory-connect refuses it.`);
    }
  }
  const rawTerms = Array.isArray(raw.terms) ? raw.terms : [];
  if (rawTerms.length !== trigger.terms.length) {
    warnings.push("A term shorter than 2 characters (or not a string) was left out.");
  }
  if (trigger.onStart && trigger.projects.length === 0) {
    warnings.push("on_start needs projects; memory-connect refuses it without them.");
  }

  let compiledIndex = 0;
  const signatures = rawSignatures.map((entry: unknown, index) => {
    const rejected = trigger.rejected.find((candidate) => candidate.index === index);
    const pattern =
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as { pattern?: unknown }).pattern === "string"
        ? (entry as { pattern: string }).pattern
        : "";
    if (rejected !== undefined) {
      return { index, pattern, valid: false, reason: `${rejected.code}: ${rejected.detail}` };
    }
    const compiled = trigger.signatures[compiledIndex++];
    return {
      index,
      pattern,
      valid: true,
      ...(compiled ? { signatureKey: compiled.signature_key } : {}),
    };
  });

  const triggers = [trigger];
  let turns = 0;
  let userMessages = 0;
  let toolCalls = 0;
  const hitThreads = new Set<string>();
  const hitTurns = new Set<string>();
  const turnsByRule = new Map<string, { rule: TriggerRule; turns: Set<string> }>();
  const samples: BacktestSample[] = [];

  for (const thread of input.threads) {
    const context = { root: thread.root, home: input.home };
    const seenTurns = new Set<string>();
    const record = (rule: TriggerRule, event: HistoryEvent, index: number, match: string) => {
      const turn = `${thread.threadId}:${event.runId}`;
      hitThreads.add(thread.threadId);
      hitTurns.add(turn);
      const entry = turnsByRule.get(ruleKey(rule)) ?? { rule, turns: new Set<string>() };
      entry.turns.add(turn);
      turnsByRule.set(ruleKey(rule), entry);
      // One sample per thread, so five samples show five conversations.
      if (
        samples.length < SAMPLE_LIMIT &&
        !samples.some((sample) => sample.threadId === thread.threadId)
      ) {
        const before = thread.events[index - 1];
        const after = thread.events[index + 1];
        samples.push({
          threadId: thread.threadId,
          title: thread.title,
          at: event.at,
          rule,
          before: before === undefined ? null : describe(before),
          match,
          after: after === undefined ? null : describe(after),
        });
      }
    };
    thread.events.forEach((event, index) => {
      const turn = `${thread.threadId}:${event.runId}`;
      if (!seenTurns.has(turn)) {
        seenTurns.add(turn);
        turns += 1;
        if (event.runOrdinal === 1) {
          for (const hit of matchOnStart(triggers, context)) {
            record(hit.rule, event, index, `first turn in ${thread.root ?? "No project"}`);
          }
        }
      }
      if (event.kind === "user") {
        userMessages += 1;
        for (const hit of matchUserText(triggers, event.text, context)) {
          const at = event.text.toLowerCase().indexOf(hit.rule.value.toLowerCase());
          record(hit.rule, event, index, `user: ${clip(event.text, at < 0 ? undefined : at)}`);
        }
      } else {
        toolCalls += 1;
        for (const hit of matchToolCall(
          triggers,
          { host: event.host, toolName: event.toolName, input: event.input },
          context,
        )) {
          record(hit.rule, event, index, `${event.toolName}: ${clip(event.label)}`);
        }
      }
    });
  }

  const threads = input.threads.length;
  if (signatures.some((signature) => !signature.valid)) {
    warnings.push("An invalid signature never fires; T3 skips it.");
  }
  if (turns > 0 && hitTurns.size / turns > TURN_RATIO_WARNING) {
    warnings.push(
      `Fires in ${((hitTurns.size / turns) * 100).toFixed(1)}% of turns (over ${TURN_RATIO_WARNING * 100}%): narrow it, or it becomes noise.`,
    );
  }
  if (threads > 0 && hitThreads.size / threads > THREAD_RATIO_WARNING) {
    warnings.push(
      `Fires in ${((hitThreads.size / threads) * 100).toFixed(1)}% of threads (over ${THREAD_RATIO_WARNING * 100}%): narrow it, or it becomes noise.`,
    );
  }
  if (hitTurns.size === 0) {
    warnings.push(`Never fired in the last ${input.days} days of this machine's history.`);
  }

  return {
    days: input.days,
    signatures,
    terms: trigger.terms.map((term) => term.term),
    projects: trigger.projects,
    onStart: trigger.onStart,
    scanned: { threads, turns, userMessages, toolCalls },
    hits: {
      threads: hitThreads.size,
      turns: hitTurns.size,
      byRule: [...turnsByRule.values()].map(({ rule, turns: ruleTurns }) => ({
        rule,
        turns: ruleTurns.size,
      })),
    },
    samples,
    warnings,
  };
}
