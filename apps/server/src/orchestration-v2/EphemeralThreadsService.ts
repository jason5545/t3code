import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

import type * as Orchestrator from "./Orchestrator.ts";

/**
 * Fork patch 11: the service tag apart from its implementation, which reaches resource cleanup,
 * scheduled tasks and thread launch; thread management reads the tag, and importing the
 * implementation there closed an import cycle that left `ThreadLaunchService` undefined.
 */
export interface EphemeralThreadsShape {
  /** Wraps a thread-management dispatch: refuses what an ephemeral thread may not do, purges on delete. */
  readonly dispatch: <E, R>(
    command: OrchestrationV2ServerCommand,
    next: (
      command: OrchestrationV2ServerCommand,
    ) => Effect.Effect<Orchestrator.OrchestratorV2DispatchResult, E, R>,
  ) => Effect.Effect<
    Orchestrator.OrchestratorV2DispatchResult,
    E | Orchestrator.OrchestratorV2Error,
    R
  >;
  readonly isEphemeral: (threadId: ThreadId) => Effect.Effect<boolean>;
  /** Ends the thread for connected clients, then removes every trace of it. */
  readonly purge: (threadId: ThreadId) => Effect.Effect<void>;
  /** Runs before provider recovery, so nothing resumes a thread whose process is gone. */
  readonly purgeAtStartup: Effect.Effect<number>;
  /** A shell replay from before a purge would miss its deletion. */
  readonly replayCrossesPurge: (afterSequence: number) => Effect.Effect<boolean>;
}

export class EphemeralThreads extends Context.Service<EphemeralThreads, EphemeralThreadsShape>()(
  "t3/orchestration-v2/EphemeralThreadsService/EphemeralThreads",
) {}
