// oxlint-disable effecttsgo/node-builtin-import -- synchronous 0600 writes, an append-only log and a walk up to `.git`, all off any turn's path.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import {
  compileSnapshot,
  formatNote,
  LIMITS,
  matchOnStart,
  matchToolCall,
  matchUserText,
  parseSnapshot,
  REPEAT_WINDOW_MS,
  selectHits,
  type CompiledTrigger,
  type Host,
  type ProjectContext,
  type TriggerHit,
  type TriggerRule,
  type TriggerSnapshot,
} from "@t3tools/memory-trigger-engine";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as ExtensionStore from "../extensions/ExtensionStore.ts";
import * as ServerSettings from "../serverSettings.ts";

/**
 * Fork patch 35: memories that declare triggers (memory-connect's `GET /api/triggers/{secret}`)
 * come back as one-line hints at the start of a turn and before a Claude tool runs. Matching only
 * reads the snapshot held in memory; the snapshot refreshes in the background.
 */
const EXTENSION_ID = "memory-triggers";
const REFRESH_INTERVAL = Duration.minutes(5);
const FETCH_TIMEOUT_MS = 10_000;
const MEMO_LIMIT = 64;
const THREAD_LIMIT = 500;
const LOG_ROTATE_BYTES = 5 * 1024 * 1024;
/** Overrides the snapshot address, for an environment without a `memory-connect` MCP server. */
const SnapshotUrlOverride = Config.String("T3CODE_MEMORY_TRIGGERS_URL").pipe(Config.option);

export type Timing = "turn_start" | "on_start" | "before_tool" | "after_tool";

export interface Delivery {
  readonly at: string;
  readonly threadId: string;
  readonly runId: string | null;
  readonly runOrdinal: number | null;
  readonly timing: Timing;
  readonly key: string;
  readonly rule: TriggerRule;
}

/**
 * A turn start's hints count only once the provider answers that run: `reached_model` marks it,
 * `revoked` takes back a run that ended first (failed, refused, stopped), so a resend gets them.
 */
interface RunMark {
  readonly at: string;
  readonly threadId: string;
  readonly runId: string;
  readonly timing: "reached_model" | "revoked";
}

type LogLine = Delivery | RunMark;

const isDelivery = (line: LogLine): line is Delivery => "key" in line;
/** Sent with the prompt, so they reach the model only if the provider took the prompt. */
const PROMPT_TIMINGS: ReadonlySet<Timing> = new Set(["turn_start", "on_start"]);

export interface TurnStartInput {
  readonly threadId: string;
  readonly runId: string;
  readonly runOrdinal: number;
  readonly cwd: string | null | undefined;
  readonly userText: string;
  readonly ephemeral: boolean;
  /** False for turns that carry no new user message: resumes, continuations, slash commands. */
  readonly prompted: boolean;
}

export interface ToolUseInput {
  readonly threadId: string;
  readonly runId: string | null;
  readonly runOrdinal: number | null;
  readonly cwd: string | null | undefined;
  readonly host: Host;
  readonly toolName: string;
  readonly input: unknown;
}

export class MemoryTriggerSnapshotError extends Schema.TaggedError<MemoryTriggerSnapshotError>()(
  "MemoryTriggerSnapshotError",
  { detail: Schema.String },
) {}

export class MemoryTriggers extends Context.Service<
  MemoryTriggers,
  {
    /** The hint block for a turn's inline context, or "" when nothing applies. */
    readonly turnStart: (input: TurnStartInput) => Effect.Effect<string>;
    /** The hint block for a Claude tool about to run, or "". */
    readonly beforeTool: (input: ToolUseInput) => Effect.Effect<string>;
    /** Another provider ran a tool: its hits go out at the thread's next turn start. */
    readonly afterTool: (input: Omit<ToolUseInput, "cwd">) => Effect.Effect<void>;
    /** The provider produced output for a run, so the hints sent with its prompt count. */
    readonly reachedModel: (runId: string) => Effect.Effect<void>;
    /** Fetches the snapshot once; offline or refused keeps the one held. */
    readonly refresh: Effect.Effect<void>;
  }
>()("t3/memoryTriggers/MemoryTriggers") {}

interface CacheFile {
  readonly source: string;
  readonly etag: string | null;
  readonly fetchedAt: string;
  readonly snapshot: TriggerSnapshot;
}

export interface MakeOptions {
  readonly directory: string;
  readonly home: string;
  /** The snapshot address now, or null when none is configured. */
  readonly snapshotUrl: Effect.Effect<string | null>;
  readonly isEnabled: () => boolean;
  readonly fetch: typeof globalThis.fetch;
}

/** The snapshot address for a memory-connect MCP address: `/mcp/<secret>` → `/api/triggers/<secret>`. */
export function snapshotUrlFromMcpUrl(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  const match = /^(.*)\/mcp\/([^/]+)\/?$/.exec(parsed.pathname);
  if (match === null) return null;
  parsed.pathname = `${match[1]}/api/triggers/${match[2]}`;
  parsed.search = "";
  return parsed.toString();
}

// The cache keeps a digest of its address, never the address: it carries the secret.
const sourceDigest = (url: string) =>
  NodeCrypto.createHash("sha256").update(url).digest("hex").slice(0, 16);

function readCache(file: string): CacheFile | null {
  if (!NodeFS.existsSync(file)) return null;
  try {
    const stored = JSON.parse(NodeFS.readFileSync(file, "utf8")) as CacheFile;
    const snapshot = parseSnapshot(stored.snapshot);
    return snapshot === null ? null : { ...stored, snapshot };
  } catch {
    return null;
  }
}

function writeCache(file: string, cache: CacheFile): void {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  NodeFS.writeFileSync(temporary, JSON.stringify(cache), { mode: 0o600 });
  NodeFS.renameSync(temporary, file);
}

/** Log lines newer than `since` (epoch ms), to rebuild the repeat window. */
function readRecentLog(file: string, since: number): ReadonlyArray<LogLine> {
  if (!NodeFS.existsSync(file)) return [];
  const recent: LogLine[] = [];
  for (const line of NodeFS.readFileSync(file, "utf8").split("\n")) {
    if (line === "") continue;
    try {
      const entry = JSON.parse(line) as LogLine;
      if (Date.parse(entry.at) >= since) recent.push(entry);
    } catch {
      // A torn last line from a crash; the rest still counts.
    }
  }
  return recent;
}

function appendLog(directory: string, file: string, deliveries: ReadonlyArray<LogLine>) {
  if (NodeFS.existsSync(file) && NodeFS.statSync(file).size > LOG_ROTATE_BYTES) {
    NodeFS.renameSync(file, `${file}.1`);
  }
  NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
  NodeFS.appendFileSync(
    file,
    deliveries.map((delivery) => `${JSON.stringify(delivery)}\n`).join(""),
    { mode: 0o600 },
  );
}

const gitRoots = new Map<string, string>();
/** The git repository root of a folder (a `.git` file or folder above it), or the folder. */
export function projectRoot(cwd: string): string {
  const known = gitRoots.get(cwd);
  if (known !== undefined) return known;
  let current = NodePath.resolve(cwd);
  let root = current;
  for (;;) {
    if (NodeFS.existsSync(NodePath.join(current, ".git"))) {
      root = current;
      break;
    }
    const parent = NodePath.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  gitRoots.set(cwd, root);
  return root;
}

const remember = <K, V>(map: Map<K, V>, key: K, value: V, limit: number) => {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value as K);
};

const isoAt = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

export const make = Effect.fn("MemoryTriggers.make")(function* (options: MakeOptions) {
  const cacheFile = NodePath.join(options.directory, "snapshot.json");
  const logFile = NodePath.join(options.directory, "deliveries.jsonl");
  let triggers: ReadonlyArray<CompiledTrigger> = [];
  let cache: CacheFile | null = null;
  const adopt = (next: CacheFile) => {
    cache = next;
    triggers = compileSnapshot(next.snapshot);
  };
  const cached = yield* Effect.sync(() => readCache(cacheFile));
  if (cached !== null) adopt(cached);

  // threadId → key → when it was last sent; the delivery log rebuilds it after a restart.
  const sent = new Map<string, Map<string, number>>();
  const markSent = (threadId: string, key: string, at: number) => {
    const keys = sent.get(threadId) ?? new Map<string, number>();
    keys.set(key, at);
    remember(sent, threadId, keys, THREAD_LIMIT);
  };
  // runId → the prompt hints a run sent that the provider has not answered yet.
  const tentative = new Map<
    string,
    {
      readonly threadId: string;
      readonly ephemeral: boolean;
      readonly sent: Array<{ readonly key: string; readonly at: number }>;
    }
  >();
  const holdTentative = (
    threadId: string,
    runId: string,
    ephemeral: boolean,
    key: string,
    at: number,
  ) => {
    const run = tentative.get(runId) ?? { threadId, ephemeral, sent: [] };
    run.sent.push({ key, at });
    remember(tentative, runId, run, THREAD_LIMIT);
  };
  const startedAt = yield* Clock.currentTimeMillis;
  const recentLog = yield* Effect.sync(() => readRecentLog(logFile, startedAt - REPEAT_WINDOW_MS));
  const marks = new Map(
    recentLog.flatMap((line) => (isDelivery(line) ? [] : [[line.runId, line.timing] as const])),
  );
  for (const line of recentLog) {
    if (!isDelivery(line)) continue;
    const prompt = PROMPT_TIMINGS.has(line.timing) && line.runId !== null;
    if (prompt && marks.get(line.runId!) === "revoked") continue;
    const at = Date.parse(line.at);
    markSent(line.threadId, line.key, at);
    // Its run ended before a restart without a mark: the next run of the thread takes it back.
    if (prompt && marks.get(line.runId!) !== "reached_model") {
      holdTentative(line.threadId, line.runId!, false, line.key, at);
    }
  }

  const pending = new Map<string, Array<TriggerHit>>();
  const threads = new Map<string, { readonly root: string | null }>();
  const notesByRun = new Map<string, string>();

  const context = (cwd: string | null | undefined): ProjectContext => ({
    root: cwd == null || cwd === "" ? null : projectRoot(cwd),
    home: options.home,
  });

  const writeLog = (lines: ReadonlyArray<LogLine>) =>
    Effect.sync(() => appendLog(options.directory, logFile, lines)).pipe(
      Effect.catchCause((cause) => Effect.logWarning("memory-triggers.log-failed", { cause })),
    );

  const record = Effect.fn("MemoryTriggers.record")(function* (
    deliveries: ReadonlyArray<Omit<Delivery, "at">>,
    ephemeral: boolean,
  ) {
    const at = yield* Clock.currentTimeMillis;
    for (const delivery of deliveries) {
      markSent(delivery.threadId, delivery.key, at);
      if (PROMPT_TIMINGS.has(delivery.timing) && delivery.runId !== null) {
        holdTentative(delivery.threadId, delivery.runId, ephemeral, delivery.key, at);
      }
    }
    // Fork patch 11: an ephemeral thread leaves no record on disk.
    if (ephemeral || deliveries.length === 0) return;
    yield* writeLog(deliveries.map((delivery) => ({ at: isoAt(at), ...delivery })));
  });

  const mark = Effect.fn("MemoryTriggers.mark")(function* (
    runId: string,
    timing: RunMark["timing"],
  ) {
    const run = tentative.get(runId);
    if (run === undefined) return;
    tentative.delete(runId);
    if (timing === "revoked") {
      const keys = sent.get(run.threadId);
      // Only what this run sent: a later delivery of the same memory still counts.
      for (const { key, at } of run.sent) if (keys?.get(key) === at) keys.delete(key);
    }
    if (run.ephemeral) return;
    const at = isoAt(yield* Clock.currentTimeMillis);
    yield* writeLog([{ at, threadId: run.threadId, runId, timing }]);
  });

  /** A new run of the thread: earlier runs the provider never answered did not deliver. */
  const revokeUnanswered = Effect.fn("MemoryTriggers.revokeUnanswered")(function* (
    threadId: string,
    runId: string,
  ) {
    const unanswered = [...tentative].flatMap(([id, run]) =>
      run.threadId === threadId && id !== runId ? [id] : [],
    );
    for (const id of unanswered) yield* mark(id, "revoked");
  });

  const sentRecently = Effect.fn("MemoryTriggers.sentRecently")(function* (threadId: string) {
    const at = yield* Clock.currentTimeMillis;
    const keys = sent.get(threadId);
    return (key: string) => {
      const last = keys?.get(key);
      return last !== undefined && at - last < REPEAT_WINDOW_MS;
    };
  });

  const turnStart = Effect.fn("MemoryTriggers.turnStart")(function* (input: TurnStartInput) {
    const memo = notesByRun.get(input.runId);
    // A retried start of the same run sends the same hints again.
    if (memo !== undefined) return memo;
    yield* revokeUnanswered(input.threadId, input.runId);
    const project = context(input.cwd);
    remember(threads, input.threadId, { root: project.root }, THREAD_LIMIT);
    const queued = pending.get(input.threadId) ?? [];
    pending.delete(input.threadId);
    if (!options.isEnabled() || triggers.length === 0 || !input.prompted) return "";
    const skip = yield* sentRecently(input.threadId);
    const onStart =
      input.runOrdinal === 1
        ? selectHits(matchOnStart(triggers, project), LIMITS.onStart, skip)
        : [];
    const chosen = new Set(onStart.map((hit) => hit.trigger.key));
    const live = new Map(triggers.map((trigger) => [trigger.key, trigger] as const));
    const turnHits = selectHits(
      [
        ...matchUserText(triggers, input.userText, project),
        // A memory edited since the tool ran sends its current summary, or nothing once removed.
        ...queued.flatMap((hit) => {
          const current = live.get(hit.trigger.key);
          return current === undefined ? [] : [{ ...hit, trigger: current }];
        }),
      ],
      LIMITS.turn,
      (key) => chosen.has(key) || skip(key),
    );
    const delivery = (hit: TriggerHit, timing: Timing) => ({
      threadId: input.threadId,
      runId: input.runId,
      runOrdinal: input.runOrdinal,
      timing,
      key: hit.trigger.key,
      rule: hit.rule,
    });
    yield* record(
      [
        ...onStart.map((hit) => delivery(hit, "on_start")),
        ...turnHits.map((hit) =>
          delivery(hit, hit.rule.kind === "term" ? "turn_start" : "after_tool"),
        ),
      ],
      input.ephemeral,
    );
    const note = formatNote([...onStart, ...turnHits]);
    remember(notesByRun, input.runId, note, MEMO_LIMIT);
    return note;
  });

  const beforeTool = Effect.fn("MemoryTriggers.beforeTool")(function* (input: ToolUseInput) {
    // A tool call means the model is working on this run.
    if (input.runId !== null && tentative.has(input.runId)) {
      yield* mark(input.runId, "reached_model");
    }
    if (!options.isEnabled() || triggers.length === 0) return "";
    const hits = matchToolCall(triggers, input, context(input.cwd));
    if (hits.length === 0) return "";
    const selected = selectHits(hits, LIMITS.tool, yield* sentRecently(input.threadId));
    yield* record(
      selected.map((hit) => ({
        threadId: input.threadId,
        runId: input.runId,
        runOrdinal: input.runOrdinal,
        timing: "before_tool" as const,
        key: hit.trigger.key,
        rule: hit.rule,
      })),
      false,
    );
    return formatNote(selected);
  });

  const afterTool = (input: Omit<ToolUseInput, "cwd">): Effect.Effect<void> =>
    Effect.sync(() => {
      if (!options.isEnabled() || triggers.length === 0) return;
      const hits = matchToolCall(triggers, input, {
        root: threads.get(input.threadId)?.root ?? null,
        home: options.home,
      });
      if (hits.length === 0) return;
      const queue = pending.get(input.threadId) ?? [];
      for (const hit of hits) {
        if (!queue.some((queued) => queued.trigger.key === hit.trigger.key)) queue.push(hit);
      }
      pending.set(input.threadId, queue);
    });

  const refresh = Effect.fn("MemoryTriggers.refresh")(function* () {
    const url = yield* options.snapshotUrl;
    if (url === null) return;
    const source = sourceDigest(url);
    const current: CacheFile | null = cache;
    const etag = current !== null && current.source === source ? current.etag : null;
    const response = yield* Effect.tryPromise({
      try: () =>
        options.fetch(url, {
          headers: etag === null ? {} : { "If-None-Match": etag },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        }),
      catch: () => new MemoryTriggerSnapshotError({ detail: "the snapshot request failed" }),
    });
    if (response.status === 304) return;
    if (!response.ok) {
      return yield* new MemoryTriggerSnapshotError({ detail: `HTTP ${response.status}` });
    }
    const snapshot = parseSnapshot(
      yield* Effect.tryPromise({
        try: () => response.json() as Promise<unknown>,
        catch: () => new MemoryTriggerSnapshotError({ detail: "the snapshot is not JSON" }),
      }),
    );
    if (snapshot === null) {
      return yield* new MemoryTriggerSnapshotError({
        detail: "the snapshot has no version 1 items",
      });
    }
    const next: CacheFile = {
      source,
      etag: response.headers.get("etag"),
      fetchedAt: isoAt(yield* Clock.currentTimeMillis),
      snapshot,
    };
    adopt(next);
    yield* Effect.sync(() => writeCache(cacheFile, next));
  });

  return MemoryTriggers.of({
    turnStart,
    beforeTool,
    afterTool,
    // Called for every streamed item, so a run with nothing pending costs one lookup, no span.
    // oxlint-disable-next-line effecttsgo/effect-fn-opportunity -- a span per streamed item is the cost this avoids.
    reachedModel: (runId) => (tentative.has(runId) ? mark(runId, "reached_model") : Effect.void),
    refresh: refresh().pipe(
      Effect.catchCause((cause) => Effect.logDebug("memory-triggers.refresh-failed", { cause })),
    ),
  });
});

const settingsSnapshotUrl = Effect.fn("MemoryTriggers.snapshotUrl")(function* (
  settings: Option.Option<ServerSettings.ServerSettingsService["Service"]>,
) {
  const override = yield* SnapshotUrlOverride.pipe(Effect.orElseSucceed(() => Option.none()));
  if (Option.isSome(override) && override.value.trim() !== "") return override.value.trim();
  if (Option.isNone(settings)) return null;
  const current = yield* settings.value.getSettings.pipe(Effect.option);
  if (Option.isNone(current)) return null;
  const server = current.value.mcpServers["memory-connect"];
  if (server === undefined || server === null || server.transport.type !== "http") return null;
  return snapshotUrlFromMcpUrl(server.transport.url);
});

export const layer = Layer.effect(
  MemoryTriggers,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const extensions = yield* Effect.serviceOption(ExtensionStore.ExtensionStore);
    const service = yield* make({
      directory: NodePath.join(config.stateDir, "memory-triggers"),
      home: NodeOS.homedir(),
      snapshotUrl: settingsSnapshotUrl(settings),
      isEnabled: () => Option.isNone(extensions) || extensions.value.isEnabled(EXTENSION_ID),
      fetch: globalThis.fetch,
    });
    yield* service.refresh.pipe(
      Effect.repeat(Schedule.spaced(REFRESH_INTERVAL)),
      Effect.forkScoped,
    );
    return service;
  }),
);

/** For `ProviderTurnStartService`: "" when the service is absent or fails, so a turn never waits. */
export const turnStartNote = (input: {
  readonly thread: { readonly id: string; readonly ephemeral?: boolean | undefined };
  readonly run: { readonly id: string; readonly ordinal: number };
  readonly cwd: string | null | undefined;
  readonly userText: string;
  readonly prompted: boolean;
}): Effect.Effect<string> =>
  Effect.serviceOption(MemoryTriggers).pipe(
    Effect.flatMap((service) =>
      Option.isNone(service)
        ? Effect.succeed("")
        : service.value.turnStart({
            threadId: input.thread.id,
            runId: input.run.id,
            runOrdinal: input.run.ordinal,
            cwd: input.cwd,
            userText: input.userText,
            ephemeral: input.thread.ephemeral === true,
            prompted: input.prompted,
          }),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("memory-triggers.turn-start-failed", { cause }).pipe(Effect.as("")),
    ),
  );

/** The turn a Claude query is running, as `ClaudeAdapter.ts` keeps it. */
interface ClaudeActiveTurn {
  readonly input: {
    readonly threadId: string;
    readonly runId: string;
    readonly runOrdinal: number;
    readonly runtimePolicy: { readonly cwd: string | null };
  };
}

/**
 * Claude's `PreToolUse` hook: a matched memory reaches the model as `additionalContext`. It only
 * advises (no `permissionDecision`), runs in this process, and answers `{}` on any failure.
 */
export const claudePreToolUseHook =
  (
    runPromise: <A>(effect: Effect.Effect<A>) => Promise<A>,
    activeTurn: Effect.Effect<ClaudeActiveTurn | null>,
  ): HookCallback =>
  (hookInput) =>
    runPromise(
      Effect.gen(function* () {
        if (hookInput.hook_event_name !== "PreToolUse") return {};
        const service = yield* Effect.serviceOption(MemoryTriggers);
        const turn = yield* activeTurn;
        if (Option.isNone(service) || turn === null) return {};
        const note = yield* service.value.beforeTool({
          threadId: turn.input.threadId,
          runId: turn.input.runId,
          runOrdinal: turn.input.runOrdinal,
          cwd: turn.input.runtimePolicy.cwd ?? hookInput.cwd,
          host: "claude-code",
          toolName: hookInput.tool_name,
          input: hookInput.tool_input,
        });
        return note === ""
          ? {}
          : {
              hookSpecificOutput: {
                hookEventName: "PreToolUse" as const,
                additionalContext: note,
              },
            };
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("memory-triggers.pre-tool-use-failed", { cause }).pipe(Effect.as({})),
        ),
      ),
    );
