import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import {
  handoffBudget,
  handoffByteCap,
  historicalMessage,
} from "@t3tools/provider-core/server/handoffBudget";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { Provider, Story, Thread } from "../../testkit/story/Story.ts";

const now = DateTime.makeUnsafe("2026-10-30T00:00:00Z");

describe("historicalMessage (fork)", () => {
  // OMP's local models emit a blank text block between thinking and each tool call.
  it("drops blank assistant messages and keeps ones with text", () => {
    const assistant = (text: string) =>
      historicalMessage({
        id: TurnItemId.make("item:assistant"),
        threadId: ThreadId.make("thread:handoff"),
        runId: RunId.make("run:source"),
        nodeId: null,
        providerThreadId: ProviderThreadId.make("provider-thread:omp"),
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "assistant_message",
        messageId: MessageId.make("message:assistant"),
        text,
        streaming: false,
      });
    assert.isNull(assistant("\n\n"));
    assert.isNull(assistant(""));
    assert.equal(assistant("\nDone.\n")?.text, "\nDone.\n");
  });
});

it.effect("carries over 64,000 bytes from Codex to a Claude side chat with a 48k token cap", () => {
  const story = Story.make({
    name: "side-chat-history-budget",
    defaultModel: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    providers: { codex: { driver: "codex" }, claude: { driver: "claudeAgent" } },
  });
  const parent = Thread.ref("portable-source");
  const side = Thread.ref("portable-side");
  const claude = { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4-6" };
  return story(
    Story.runningTurn(parent, "Read the document"),
    Story.emit(
      Provider.assistantMessage(parent, "HISTORY_BEGIN" + "a".repeat(70_000) + "HISTORY_END"),
    ),
    Story.emit(Provider.turnCompleted(parent)),
    Story.when(Thread.fork(parent, side, { sideChat: true })),
    Story.when(Thread.send(side, "Review it", { modelSelection: claude })),
    Story.turnStarts(side, /HISTORY_BEGINa{70000}HISTORY_END[\s\S]*Review it/, {
      provider: story.providers.claude,
    }),
  ).pipe(
    Effect.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({ T3CODE_CONTEXT_HANDOFF_TOKEN_CAP: "48000" }),
      ),
    ),
  );
});

it("keeps the target window and work reserve even with a raised history budget", () => {
  const historyByteCap = handoffByteCap(48_000);
  assert.equal(historyByteCap, 192_000);
  assert.equal(handoffByteCap(16_000), 64_000);
  const input = {
    historyByteCap,
    userText: "go",
    attachments: [],
    nativeContextEstimate: 0,
    providerThread: { contextUsage: { usedTokens: 100_000, maxTokens: 128_000 } },
  };
  assert.equal(handoffBudget(input), 11_996);
  assert.equal(handoffBudget({ ...input, modelContextWindow: 110_000 }), 0);
});
