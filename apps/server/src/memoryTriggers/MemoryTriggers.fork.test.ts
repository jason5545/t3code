// oxlint-disable effecttsgo/node-builtin-import -- the service keeps its cache and log in a real folder.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import * as MemoryTriggers from "./MemoryTriggers.ts";
import { providerAnswered } from "./observer.ts";

const snapshot = (summary: string) => ({
  version: 1,
  count: 1,
  items: [
    {
      key: "wrangler-d1",
      summary,
      importance: "important",
      triggers: {
        signatures: [
          { tool: "bash", target: "command", pattern_kind: "cmd", pattern: "wrangler d1 execute" },
        ],
        terms: ["switchModelsOnFlag"],
      },
    },
  ],
});

const tempDir = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-memory-triggers-"));

/** A fetch that answers from a list, recording the If-None-Match it was sent. */
const scriptedFetch = (answers: Array<() => Response>) => {
  const sentEtags: Array<string | null> = [];
  const fetch = ((_url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    sentEtags.push(headers.get("If-None-Match"));
    const next = answers.shift();
    return next === undefined ? Promise.reject(new Error("offline")) : Promise.resolve(next());
  }) as typeof globalThis.fetch;
  return { fetch, sentEtags };
};

const json = (body: unknown, etag: string) =>
  new Response(JSON.stringify(body), { status: 200, headers: { ETag: etag } });

const makeService = (directory: string, fetch: typeof globalThis.fetch) =>
  MemoryTriggers.make({
    directory,
    home: "/Users/me",
    snapshotUrl: Effect.succeed("https://memory.test/api/triggers/secret"),
    isEnabled: () => true,
    fetch,
  });

const turn = (runId: string, text: string, ephemeral = false) => ({
  threadId: "thread-1",
  runId,
  runOrdinal: 2,
  cwd: null,
  userText: text,
  ephemeral,
  prompted: true,
});

describe("MemoryTriggers (fork patch 35)", () => {
  it("builds the snapshot address from the memory-connect MCP address", () => {
    assert.equal(
      MemoryTriggers.snapshotUrlFromMcpUrl("https://worker.example.dev/mcp/abc123"),
      "https://worker.example.dev/api/triggers/abc123",
    );
    assert.isNull(MemoryTriggers.snapshotUrlFromMcpUrl("https://worker.example.dev/other"));
  });

  it.effect("keeps the old snapshot when the server answers 304", () =>
    Effect.gen(function* () {
      const { fetch, sentEtags } = scriptedFetch([
        () => json(snapshot("first summary"), '"v1-1-a"'),
        () => new Response(null, { status: 304 }),
      ]);
      const service = yield* makeService(tempDir(), fetch);
      yield* service.refresh;
      yield* service.refresh;
      assert.deepEqual(sentEtags, [null, '"v1-1-a"']);
      const note = yield* service.turnStart(turn("run-1", "check switchModelsOnFlag"));
      assert.include(note, "[memory] wrangler-d1 — first summary");
    }),
  );

  it.effect("falls back to the disk cache when the snapshot address cannot be reached", () =>
    Effect.gen(function* () {
      const directory = tempDir();
      const online = yield* makeService(
        directory,
        scriptedFetch([() => json(snapshot("cached summary"), '"v1-1-b"')]).fetch,
      );
      yield* online.refresh;
      const cacheMode = NodeFS.statSync(NodePath.join(directory, "snapshot.json")).mode & 0o777;
      assert.equal(cacheMode, 0o600);
      const offline = yield* makeService(directory, scriptedFetch([]).fetch);
      yield* offline.refresh;
      assert.include(
        yield* offline.turnStart(turn("run-1", "switchModelsOnFlag again")),
        "cached summary",
      );
    }),
  );

  it.effect("does not resend a memory to the same thread within four hours", () =>
    Effect.gen(function* () {
      const service = yield* makeService(
        tempDir(),
        scriptedFetch([() => json(snapshot("summary"), '"v1-1-c"')]).fetch,
      );
      yield* service.refresh;
      assert.notEqual(yield* service.turnStart(turn("run-1", "switchModelsOnFlag")), "");
      yield* service.reachedModel("run-1");
      yield* TestClock.adjust("3 hours");
      assert.equal(yield* service.turnStart(turn("run-2", "switchModelsOnFlag")), "");
      yield* TestClock.adjust("61 minutes");
      assert.notEqual(yield* service.turnStart(turn("run-3", "switchModelsOnFlag")), "");
    }),
  );

  it.effect("takes back a turn start's hint when the provider never answered the run", () =>
    Effect.gen(function* () {
      const directory = tempDir();
      const fetch = () => scriptedFetch([() => json(snapshot("summary"), '"v1-1-g"')]).fetch;
      const service = yield* makeService(directory, fetch());
      yield* service.refresh;
      // Run 1 fails before any output; the resend is a new run and gets the hint.
      assert.notEqual(yield* service.turnStart(turn("run-1", "switchModelsOnFlag")), "");
      assert.notEqual(yield* service.turnStart(turn("run-2", "switchModelsOnFlag")), "");
      // Run 2 is answered, so run 3 within the window gets nothing.
      yield* service.reachedModel("run-2");
      assert.equal(yield* service.turnStart(turn("run-3", "switchModelsOnFlag")), "");
      const log = NodeFS.readFileSync(NodePath.join(directory, "deliveries.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { runId: string; timing: string });
      assert.deepEqual(
        log.map(({ runId, timing }) => `${runId} ${timing}`),
        ["run-1 turn_start", "run-1 revoked", "run-2 turn_start", "run-2 reached_model"],
      );
    }),
  );

  it.effect("rebuilds the window after a restart by the same rule", () =>
    Effect.gen(function* () {
      const fetch = () => scriptedFetch([() => json(snapshot("summary"), '"v1-1-h"')]).fetch;
      // Unanswered before the restart: the next run after it sends again.
      const unanswered = tempDir();
      const before = yield* makeService(unanswered, fetch());
      yield* before.refresh;
      yield* before.turnStart(turn("run-1", "switchModelsOnFlag"));
      const after = yield* makeService(unanswered, fetch());
      yield* after.refresh;
      assert.notEqual(yield* after.turnStart(turn("run-2", "switchModelsOnFlag")), "");
      // Answered before the restart: still within the window.
      const answered = tempDir();
      const first = yield* makeService(answered, fetch());
      yield* first.refresh;
      yield* first.turnStart(turn("run-1", "switchModelsOnFlag"));
      yield* first.reachedModel("run-1");
      const second = yield* makeService(answered, fetch());
      yield* second.refresh;
      assert.equal(yield* second.turnStart(turn("run-2", "switchModelsOnFlag")), "");
      // Revoked before the restart: stays revoked.
      const revoked = tempDir();
      const one = yield* makeService(revoked, fetch());
      yield* one.refresh;
      yield* one.turnStart(turn("run-1", "switchModelsOnFlag"));
      yield* one.turnStart(turn("run-2", "unrelated"));
      const two = yield* makeService(revoked, fetch());
      yield* two.refresh;
      assert.notEqual(yield* two.turnStart(turn("run-3", "switchModelsOnFlag")), "");
    }),
  );

  it("counts only items the provider produced as an answer", () => {
    const item = (fields: Record<string, unknown>) =>
      ({
        nativeItemRef: { driver: "antigravity", nativeId: "n", strength: "strong" },
        ...fields,
      }) as unknown as Parameters<typeof providerAnswered>[0];
    assert.isTrue(providerAnswered(item({ type: "assistant_message", text: "Hi" })));
    assert.isTrue(providerAnswered(item({ type: "command_execution", input: "ls" })));
    assert.isFalse(providerAnswered(item({ type: "assistant_message", text: "  " })));
    assert.isFalse(providerAnswered(item({ type: "error" })));
    // T3's own "Preparing workspace" step has no native reference.
    assert.isFalse(
      providerAnswered(item({ type: "command_execution", input: "x", nativeItemRef: null })),
    );
  });

  it.effect("queues another provider's tool call for the thread's next turn", () =>
    Effect.gen(function* () {
      const service = yield* makeService(
        tempDir(),
        scriptedFetch([() => json(snapshot("summary"), '"v1-1-d"')]).fetch,
      );
      yield* service.refresh;
      assert.equal(yield* service.turnStart(turn("run-1", "hello")), "");
      yield* service.afterTool({
        threadId: "thread-1",
        runId: "run-1",
        runOrdinal: 1,
        host: "import",
        toolName: "bash",
        input: { command: "wrangler d1 execute memory-db --local --command 'SELECT 1'" },
      });
      assert.include(yield* service.turnStart(turn("run-2", "next")), "[memory] wrangler-d1");
    }),
  );

  it.effect("logs deliveries but leaves no record for an ephemeral thread", () =>
    Effect.gen(function* () {
      const directory = tempDir();
      const service = yield* makeService(
        directory,
        scriptedFetch([() => json(snapshot("summary"), '"v1-1-e"')]).fetch,
      );
      yield* service.refresh;
      const log = NodePath.join(directory, "deliveries.jsonl");
      assert.notEqual(yield* service.turnStart(turn("run-1", "switchModelsOnFlag", true)), "");
      assert.isFalse(NodeFS.existsSync(log));
      yield* service.turnStart({ ...turn("run-2", "switchModelsOnFlag"), threadId: "thread-2" });
      const [line] = NodeFS.readFileSync(log, "utf8").trim().split("\n");
      assert.deepInclude(JSON.parse(line!), {
        threadId: "thread-2",
        runId: "run-2",
        timing: "turn_start",
        key: "wrangler-d1",
        rule: { kind: "term", value: "switchModelsOnFlag" },
      });
    }),
  );

  it.effect("answers Claude's PreToolUse hook with additionalContext and no decision", () =>
    Effect.gen(function* () {
      const service = yield* makeService(
        tempDir(),
        scriptedFetch([() => json(snapshot("summary"), '"v1-1-f"')]).fetch,
      );
      yield* service.refresh;
      // The hook is a plain SDK callback; the Claude adapter hands it a runPromiseWith the same way.
      // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- see above
      const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
      const hook = MemoryTriggers.claudePreToolUseHook(
        (effect) =>
          runPromise(Effect.provideService(effect, MemoryTriggers.MemoryTriggers, service)),
        Effect.succeed({
          input: { threadId: "t", runId: "r", runOrdinal: 1, runtimePolicy: { cwd: null } },
        }),
      );
      const output = yield* Effect.promise(() =>
        hook(
          {
            hook_event_name: "PreToolUse",
            tool_name: "Bash",
            tool_input: { command: "wrangler d1 execute memory-db --local --command 'SELECT 1'" },
            tool_use_id: "toolu_1",
            session_id: "s",
            transcript_path: "/tmp/t",
            cwd: "/tmp",
          },
          "toolu_1",
          { signal: new AbortController().signal },
        ),
      );
      assert.deepEqual(Object.keys(output), ["hookSpecificOutput"]);
      const specific = (output as { hookSpecificOutput: Record<string, unknown> })
        .hookSpecificOutput;
      assert.equal(specific.hookEventName, "PreToolUse");
      assert.isUndefined(specific.permissionDecision);
      assert.include(String(specific.additionalContext), "[memory] wrangler-d1 — summary");
    }),
  );
});
