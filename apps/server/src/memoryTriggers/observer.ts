import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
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

/**
 * Fork patch 35: other providers' tool steps, as T3 records them, queue matched memories for the
 * thread's next turn start. Claude's hook sees its calls before they run, so its items are skipped.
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
        if (seen.has(item.id) || item.nativeItemRef?.driver === "claudeAgent") return Effect.void;
        const call = toolCallOf(item);
        if (call === null) return Effect.void;
        seen.add(item.id);
        if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value as string);
        return triggers.value.afterTool({
          threadId: item.threadId,
          runId: item.runId ?? null,
          runOrdinal: null,
          ...call,
        });
      }),
      Effect.catchCause((cause) =>
        Effect.logWarning("memory-triggers.observer-stopped", { cause }),
      ),
      Effect.forkScoped,
    );
  }),
);
