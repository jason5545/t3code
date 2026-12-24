import * as NodeOS from "node:os";

import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { backtest } from "@t3tools/memory-trigger-engine";
import { builtInExtension } from "@t3tools/shared/builtInExtensions";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { readHistory } from "../memoryTriggers/history.ts";
import type { ServerExtension } from "./points.ts";

const DEFAULT_DAYS = 30;
const MAX_DAYS = 180;

const TriggerSignatureInput = Schema.Struct({
  tool: Schema.String,
  target: Schema.String,
  pattern_kind: Schema.String,
  pattern: Schema.String,
  negate: Schema.optional(Schema.Boolean),
});

const MemoryTriggerTestParameters = Schema.Struct({
  triggers: Schema.Struct({
    signatures: Schema.optional(Schema.Array(TriggerSignatureInput)),
    terms: Schema.optional(Schema.Array(Schema.String)),
    projects: Schema.optional(Schema.Array(Schema.String)),
    on_start: Schema.optional(Schema.Boolean),
  }),
  days: Schema.optional(Schema.Finite),
});

const MemoryTriggerTestTool = Tool.make("memory_trigger_test", {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  description:
    "Before saving a memory with `triggers`, run them over this machine's past conversations (user messages and every provider's tool calls, last `days` days, default 30). Returns whether each signature is valid and why not, how many threads and turns would have fired, up to 5 samples with the step before and after, and a warning when it fires too often. Same engine T3 uses to send memory hints.",
  parameters: MemoryTriggerTestParameters,
  success: Schema.Unknown,
}).annotate(Tool.Readonly, true);

const MemoryTriggerToolkit = Toolkit.make(MemoryTriggerTestTool);

const handlers = McpToolAccess.toLayer(
  MemoryTriggerToolkit,
  Effect.gen(function* () {
    const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
    return {
      memory_trigger_test: McpToolAccess.readsHistory(({ triggers, days }) => {
        if (Option.isNone(sql)) {
          return Effect.fail(
            new OrchestratorMcpFailure({
              code: "provider_unavailable",
              message: "This server has no history to test against.",
            }),
          );
        }
        const window = Math.min(MAX_DAYS, Math.max(1, Math.round(days ?? DEFAULT_DAYS)));
        return readHistory(window).pipe(
          Effect.provideService(SqlClient.SqlClient, sql.value),
          Effect.map((threads) =>
            backtest({ triggers, days: window, threads, home: NodeOS.homedir() }),
          ),
          Effect.mapError(
            (cause) =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: `Could not read this server's history: ${String(cause)}`,
              }),
          ),
        );
      }),
    };
  }),
);

/** Fork patch 35: the backtest the memory-writing agent runs before it saves `triggers`. */
export const memoryTriggers: ServerExtension = {
  ...builtInExtension("memory-triggers"),
  contributes: {
    mcpToolkits: [(register) => register(MemoryTriggerToolkit, handlers)],
  },
};
