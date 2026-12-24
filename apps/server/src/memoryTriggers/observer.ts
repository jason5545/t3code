import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { Host } from "@t3tools/memory-trigger-engine";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import { MemoryTriggers, type ToolUseInput } from "./MemoryTriggers.ts";

const SEEN_LIMIT = 4_000;

/** The harness-memory host a provider's tool names follow; unknown hosts pass canonical names. */
export const hostForDriver = (driver: string | undefined): Host =>
  driver === "codex" ? "codex" : driver === "opencode" ? "opencode" : "import";

/** A finished-or-running tool step as a call to match, or null for anything else. */
function toolCallOf(
  item: OrchestrationV2TurnItem,
): Pick<ToolUseInput, "host" | "toolName" | "input"> | null {
  const driver = item.nativeItemRef?.driver;
  switch (item.type) {
    case "command_execution":
      return item.input.trim() === ""
        ? null
        : { host: "import", toolName: "bash", input: { command: item.input } };
    case "file_change":
      return { host: "import", toolName: "edit", input: { file_path: item.fileName } };
    case "dynamic_tool":
      return item.input === undefined || item.toolName == null
        ? null
        : { host: hostForDriver(driver), toolName: item.toolName, input: item.input };
    default:
      return null;
  }
}

const ANSWER_TYPES: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "assistant_message",
  "reasoning",
  "command_execution",
  "file_change",
  "dynamic_tool",
  "web_search",
  "file_search",
  "todo_list",
  "proposed_plan",
  "user_input_request",
  "approval_request",
  "subagent",
]);

/**
 * The provider answered the prompt: an item it produced (T3's own items, such as "Preparing
 * workspace", carry no native reference), with text when it is a message or reasoning.
 */
export function providerAnswered(item: OrchestrationV2TurnItem): boolean {
  if (item.nativeItemRef == null || !ANSWER_TYPES.has(item.type)) return false;
  return item.type === "assistant_message" || item.type === "reasoning"
    ? item.text.trim() !== ""
    : true;
}

/**
 * Fork patch 35: other providers' tool steps, as T3 records them, queue matched memories for the
 * thread's next turn start. Claude's hook sees its calls before they run, so its items are skipped
 * for that, though every provider's output still confirms that a run's prompt hints arrived.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const triggers = yield* Effect.serviceOption(MemoryTriggers);
    const eventSinkOption = yield* Effect.serviceOption(EventSink.EventSinkV2);
    if (Option.isNone(triggers) || Option.isNone(eventSinkOption)) return;
    const eventSink = eventSinkOption.value;
    const seen = new Set<string>();
    const afterSequence = yield* eventSink.latestSequence();
    yield* eventSink.stream({ afterSequence, eventType: "turn-item.updated" }).pipe(
      Stream.runForEach(({ event }) => {
        if (event.type !== "turn-item.updated") return Effect.void;
        const item = event.payload;
        const answered =
          item.runId != null && providerAnswered(item)
            ? triggers.value.reachedModel(item.runId)
            : Effect.void;
        if (seen.has(item.id) || item.nativeItemRef?.driver === "claudeAgent") return answered;
        const call = toolCallOf(item);
        if (call === null) return answered;
        seen.add(item.id);
        if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value as string);
        return answered.pipe(
          Effect.andThen(
            triggers.value.afterTool({
              threadId: item.threadId,
              runId: item.runId ?? null,
              runOrdinal: null,
              ...call,
            }),
          ),
        );
      }),
      Effect.catchCause((cause) =>
        Effect.logWarning("memory-triggers.observer-stopped", { cause }),
      ),
      Effect.forkScoped,
    );
  }),
);
