import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  backgroundWorkHoldsCompletion,
  backgroundWorkNeedsUserAction,
  derivePendingBackgroundWork,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Atom from "effect/reactivity/Atom";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import type { OrchestrationV2RunStatus } from "@t3tools/contracts/orchestrationV2";
import type { ThreadStructure, ThreadStructureTurnItem } from "./models.ts";
import type { createEnvironmentThreadDetailAtoms } from "./threadDetail.ts";

const motions = {
  idle: { row: 0, duration: 3200 },
  thinking: { row: 1, duration: 3000 },
  coding: { row: 2, duration: 2000 },
  hold: { row: 3, duration: 2800 },
  takeoff: { row: 4, duration: 2200 },
  done: { row: 5, duration: 3600 },
} as const;
type RightSeatMotion = keyof typeof motions;
type Steady = Exclude<RightSeatMotion, "takeoff" | "done">;

interface RightSeatSnapshot {
  readonly runId: string | null;
  readonly status: OrchestrationV2RunStatus | null;
  readonly steady: Steady;
  readonly pending: string | null;
  readonly accepted: string | null;
}

function cardStatus(item: ThreadStructureTurnItem) {
  switch (item.type) {
    case "secret_request":
      return item.secretStatus;
    case "link_request":
      return item.linkStatus;
    case "handoff_request":
      return item.handoffStatus;
    case "feedback_request":
      return item.feedbackStatus;
  }
  return null;
}

function isExecuting(status: OrchestrationV2RunStatus | null) {
  return status === "starting" || status === "running";
}

function isActive(status: OrchestrationV2RunStatus | null) {
  return isExecuting(status) || status === "preparing" || status === "waiting";
}

const work = new Set<ThreadStructureTurnItem["type"]>([
  "command_execution",
  "file_change",
  "dynamic_tool",
  "file_search",
  "web_search",
  "subagent",
  "compaction",
]);

// 只訂閱目前對話的結構，不讀取訊息、工具參數或逐字串流。
export function rightSeatSnapshot(thread: ThreadStructure | null): RightSeatSnapshot | null {
  if (!thread) return null;
  let current: ThreadStructure["runs"][number] | undefined;
  let latest: ThreadStructure["runs"][number] | undefined;
  for (const run of thread.runs) {
    if (run.threadId !== thread.thread.id) continue;
    if (isActive(run.status) && (!current || run.ordinal > current.ordinal)) current = run;
    if (run.status !== "queued" && (!latest || run.ordinal > latest.ordinal)) latest = run;
  }
  const run = current ?? latest;
  if (
    run &&
    thread.messages.some(
      (message) => message.id === run.userMessageId && message.idleCompaction !== undefined,
    )
  ) {
    return { runId: null, status: null, steady: "idle", pending: null, accepted: null };
  }
  const runId = run?.id ?? null;
  const status = run?.status ?? null;
  let pending: string | null = null;
  let accepted: string | null = null;
  let steady: Steady = "idle";
  if (current || status === "completed") {
    if (current && status !== "waiting") steady = "thinking";
    if (!current) {
      const tasks = derivePendingBackgroundWork({
        latestRun: latest,
        providerThreads: thread.providerThreads,
        turnItems: thread.turnItems,
        activeProviderThreadId: thread.thread.activeProviderThreadId,
        runs: thread.runs,
        pullRequests: thread.thread.pullRequests,
      });
      if (backgroundWorkNeedsUserAction(tasks)) steady = "hold";
      else if (backgroundWorkHoldsCompletion(tasks)) steady = "coding";
    }
    for (const item of thread.turnItems) {
      if (item.runId !== runId || item.threadId !== thread.thread.id) continue;
      if (current && item.status === "running" && work.has(item.type)) steady = "coding";
      const card = cardStatus(item);
      if (card === "pending" && (current || item.type === "link_request")) pending = item.id;
      if (card === "linked" || card === "saved" || card === "accepted" || card === "sent")
        accepted = item.id;
    }
    // 非同步提問可能在原來的執行結束後仍需回覆。其他要求只跟隨本輪。
    const nodes =
      thread.runtimeRequests.length > 0
        ? new Set(
            thread.nodes
              .filter((node) => node.threadId === thread.thread.id && node.runId === runId)
              .map((node) => node.id),
          )
        : null;
    for (const request of thread.runtimeRequests) {
      if (request.kind === "dynamic_tool_call" || request.kind === "auth_refresh") continue;
      if (request.status !== "pending" && request.status !== "resolved") continue;
      if (request.responseCapability.type === "not_resumable") continue;
      if (
        (!current || !nodes?.has(request.nodeId)) &&
        request.responseCapability.type !== "message"
      )
        continue;
      if (request.status === "pending") pending = request.id;
      else if (
        request.decision === "accept" ||
        request.decision === "acceptAlways" ||
        request.decision === "acceptForSession" ||
        request.answers !== undefined
      )
        accepted = request.id;
    }
    if (pending !== null) steady = "hold";
  }
  return { runId, status, steady, pending, accepted };
}

export function rightSeatMotion(
  before: RightSeatSnapshot | null,
  now: RightSeatSnapshot,
): RightSeatMotion {
  if (!before || now.steady === "hold" || now.runId === null) return now.steady;
  if (
    now.runId === before.runId &&
    isActive(before.status) &&
    now.status === "completed" &&
    now.steady === "idle"
  )
    return "done";
  if (
    isExecuting(now.status) &&
    (before.runId !== now.runId ||
      before.status === "preparing" ||
      (before.pending !== null && now.accepted === before.pending))
  )
    return "takeoff";
  return now.steady;
}

function rightSeatFrame(motion: RightSeatMotion, column = 8) {
  return { motion, row: motions[motion].row, column };
}
type Frame = ReturnType<typeof rightSeatFrame>;

type DetailAtoms = Pick<
  ReturnType<typeof createEnvironmentThreadDetailAtoms>,
  "statusAtom" | "structureValueAtom"
>;

// 每個畫面各自訂閱。同一串離線再連線，或換到另一串，第一筆資料只用來決定當下姿勢。
export function rightSeatAtom(details: DetailAtoms, ref: ScopedThreadRef, reduced: boolean) {
  return Atom.make((get): Frame | null => {
    if (get(details.statusAtom(ref)) !== "live") return null;
    const source = details.structureValueAtom(ref, rightSeatSnapshot);
    let previous: RightSeatSnapshot | null = null;
    let playing: RightSeatMotion | null = null;
    let animation: Fiber.Fiber<void> | undefined;
    get.addFinalizer(() => animation?.interruptUnsafe());

    const play = Effect.fn("RightSeat.play")(function* (name: RightSeatMotion) {
      playing = name;
      const { duration } = motions[name];
      if (reduced) {
        get.setSelf(rightSeatFrame(name));
        if (name === "done" || name === "takeoff") yield* Effect.sleep(duration);
        return;
      }
      for (let column = 0; column < 16; column++) {
        get.setSelf(rightSeatFrame(name, column));
        yield* Effect.sleep(duration / 16);
      }
    });

    // 每次變更只播一輪。起飛時繼續接收工具進度，待回覆、停止或結束則立刻切換。
    const update = (next: RightSeatSnapshot | null) => {
      if (next === null) {
        animation?.interruptUnsafe();
        previous = null;
        playing = null;
        get.setSelf(null);
        return;
      }
      const motion = rightSeatMotion(previous, next);
      const sameRun = previous?.runId === next.runId;
      // 核准和續跑有時分成兩次更新，等同一輪真的繼續才起飛。
      previous =
        sameRun &&
        next.status === "waiting" &&
        next.pending === null &&
        next.accepted !== null &&
        next.accepted === previous?.pending
          ? { ...next, pending: next.accepted }
          : next;
      if (
        sameRun &&
        (playing === motion ||
          (playing === "takeoff" && isExecuting(next.status) && motion !== "hold"))
      )
        return;
      animation?.interruptUnsafe();
      animation = Effect.runFork(
        Effect.gen(function* () {
          yield* play(motion);
          if (previous && (motion === "done" || motion === "takeoff")) yield* play(previous.steady);
        }),
      );
    };
    const initial = get.once(source);
    get.subscribe(source, update);
    if (initial) update(initial);
    return initial ? rightSeatFrame(initial.steady, reduced ? 8 : 0) : null;
  }).pipe(Atom.setIdleTTL(0), Atom.withLabel("right-seat"));
}
