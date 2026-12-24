import { assert, describe, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";

import { makeFakePi, makeFakePiAdapter, PI_INSTANCE_ID, pi } from "./fakePi.testkit.ts";

const layerTest = AdapterHarness.testLayer();

const openPi = Effect.fn("PiForkTest.open")(function* () {
  const fake = yield* makeFakePi();
  const harness = yield* AdapterHarness.open(yield* makeFakePiAdapter(fake), {
    threadId: ThreadId.make("thread-pi-fork-test"),
    providerSessionId: ProviderSessionId.make("provider-session-pi-fork-test"),
    modelSelection: { instanceId: PI_INSTANCE_ID, model: "default" },
    runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: null },
    backgroundCompaction: Effect.succeed(false),
  });
  return { fake, harness, thread: yield* harness.ensureThread() };
});

describe("PiAdapter (fork)", () => {
  it.effect("mirrors OMP todo results into the turn's todo list", () =>
    Effect.gen(function* () {
      const { fake, harness, thread } = yield* openPi();
      yield* thread.startTurn("Hello pi");
      yield* fake.takeRequest("prompt");
      yield* fake.emit(pi.agentStart);
      const todo = (toolCallId: string, details: unknown, isError = false) =>
        fake.emit({
          type: "tool_execution_end",
          toolCallId,
          toolName: "todo",
          result: { content: [{ type: "text", text: "ok" }], details },
          isError,
        });
      yield* todo("todo-1", {
        op: "init",
        storage: "session",
        phases: [
          {
            name: "Fix",
            tasks: [
              { content: "Find the bug", status: "in_progress" },
              { content: "Patch it", status: "pending" },
            ],
          },
        ],
      });
      const first = yield* harness.awaitEventOf("plan.updated");
      if (first.plan.kind !== "todo_list") return yield* Effect.die("Expected a todo plan");
      assert.deepEqual(
        first.plan.steps.map(({ text, status }) => ({ text, status })),
        [
          { text: "Find the bug", status: "running" },
          { text: "Patch it", status: "pending" },
        ],
      );
      assert.equal(first.plan.status, "active");
      const item = yield* harness.awaitEventOf(
        "turn_item.updated",
        (event) => event.turnItem.type === "todo_list",
      );
      if (item.turnItem.type !== "todo_list") return yield* Effect.die("Expected a todo list");
      assert.equal(item.turnItem.planId, first.plan.id);

      // A view or failed call leaves the list alone; the next change updates the same plan.
      yield* todo("todo-2", { op: "view", storage: "session", phases: [] });
      yield* todo("todo-3", { op: "done", phases: [] }, true);
      yield* todo("todo-4", {
        op: "done",
        storage: "session",
        phases: [
          { name: "Fix", tasks: [{ content: "Find the bug", status: "completed" }] },
          { name: "Verify", tasks: [{ content: "Old idea", status: "abandoned" }] },
        ],
      });
      const second = yield* harness.awaitEventOf(
        "plan.updated",
        (event) => event.plan.status === "completed",
      );
      if (second.plan.kind !== "todo_list") return yield* Effect.die("Expected a todo plan");
      assert.equal(second.plan.id, first.plan.id);
      assert.deepEqual(
        second.plan.steps.map(({ text }) => text),
        ["Fix: Find the bug", "Verify: Old idea"],
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps context usage on a turn Stop terminates", () =>
    Effect.gen(function* () {
      const { fake, harness, thread } = yield* openPi();
      const turn = yield* thread.startTurn("Hello pi");
      yield* fake.takeRequest("prompt");
      yield* fake.emit(pi.agentStart);
      yield* turn.awaitStarted();
      fake.queueStats({
        contextUsage: { tokens: 42_000, contextWindow: 200_000 },
        tokens: { input: 40_000, cacheRead: 1_500, output: 500 },
      });
      yield* turn.interrupt({ requestRuntimeRestart: true });
      yield* fake.closeStdout;
      const stopped = yield* harness.awaitEventOf(
        "provider_turn.updated",
        (event) => event.providerTurn.status === "interrupted",
      );
      // Stats tokens are session totals, so only the context usage comes from them.
      assert.deepInclude(stopped.providerTurn.tokenUsage, {
        usedTokens: 42_000,
        maxTokens: 200_000,
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
