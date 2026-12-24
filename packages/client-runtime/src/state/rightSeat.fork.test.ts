import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2RunStatus,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { v2MessageRow, v2Now, v2Projection, v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import { createEnvironmentThreadDetailAtoms } from "./threadDetail.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE, type EnvironmentThreadState } from "./threadState.ts";
import { rightSeatAtom, rightSeatMotion, rightSeatSnapshot } from "./rightSeat.ts";

const runId = RunId.make("run");
const nodeId = NodeId.make("node");
const questionId = RuntimeRequestId.make("ask");
const row = v2MessageRow("HOLD SHORT / CTO", 1).item;
if (row.type !== "user_message") throw new Error("測試資料缺少使用者訊息");
const message = { ...row, runId };
const command = {
  ...message,
  type: "command_execution",
  status: "running",
  input: "vp test",
  completedAt: null,
} as const;

function projection(
  status: OrchestrationV2RunStatus,
  overrides: Partial<OrchestrationV2ThreadProjection> = {},
): OrchestrationV2ThreadProjection {
  return {
    ...v2Projection,
    runs: [
      {
        id: runId,
        ordinal: 1,
        threadId: v2ThreadId,
        providerInstanceId: v2Projection.thread.providerInstanceId,
        modelSelection: v2Projection.thread.modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("go"),
        rootNodeId: nodeId,
        activeAttemptId: null,
        status,
        requestedAt: v2Now,
        startedAt: v2Now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    nodes: [
      {
        id: nodeId,
        threadId: v2ThreadId,
        runId,
        parentNodeId: null,
        rootNodeId: nodeId,
        kind: "root_turn",
        status: "running",
        countsForRun: true,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: v2Now,
        completedAt: null,
      },
    ],
    turnItems: [message],
    ...overrides,
  };
}
const request = {
  id: questionId,
  nodeId,
  providerTurnId: null,
  nativeRequestRef: null,
  kind: "command",
  status: "pending",
  responseCapability: {
    type: "live",
    providerSessionId: ProviderSessionId.make("provider-session"),
  },
  createdAt: v2Now,
  resolvedAt: null,
} as const;

it("只在實際起跑、核准續跑與同一輪成功結束時播放一次，開啟舊對話不重播", () => {
  const idle = rightSeatSnapshot(v2Projection)!;
  const thinking = rightSeatSnapshot(projection("running"))!;
  const coding = rightSeatSnapshot(projection("running", { turnItems: [command] }))!;
  const hold = rightSeatSnapshot(
    projection("waiting", { turnItems: [command], runtimeRequests: [request] }),
  )!;
  const answer = (decision: "accept" | "decline" | "cancel") =>
    rightSeatSnapshot(
      projection("running", { runtimeRequests: [{ ...request, status: "resolved", decision }] }),
    )!;
  const done = rightSeatSnapshot(projection("completed"))!;
  expect([
    rightSeatMotion(null, idle),
    rightSeatMotion(idle, thinking),
    rightSeatMotion(null, thinking),
    rightSeatMotion(thinking, coding),
    rightSeatMotion(coding, hold),
    rightSeatMotion(hold, answer("accept")),
    rightSeatMotion(hold, answer("decline")),
    rightSeatMotion(hold, answer("cancel")),
    rightSeatMotion(coding, done),
    rightSeatMotion(done, done),
    rightSeatMotion(null, done),
  ]).toEqual([
    "idle",
    "takeoff",
    "thinking",
    "coding",
    "hold",
    "takeoff",
    "thinking",
    "thinking",
    "done",
    "idle",
    "idle",
  ]);
  for (const status of [
    "failed",
    "cancelled",
    "interrupted",
    "rolled_back",
    "queued",
    "waiting",
  ] as const) {
    expect(rightSeatMotion(thinking, rightSeatSnapshot(projection(status))!)).toBe("idle");
  }
  expect(rightSeatMotion(thinking, { ...done, runId: "unrelated" })).toBe("idle");
  expect(
    rightSeatSnapshot(
      projection("running", {
        turnItems: [
          { ...command, runId: RunId.make("old") },
          { ...command, threadId: ThreadId.make("other") },
        ],
      }),
    )?.steady,
  ).toBe("thinking");
  expect(
    rightSeatMotion(
      thinking,
      rightSeatSnapshot(
        projection("completed", {
          runtimeRequests: [
            { ...request, kind: "user_input", responseCapability: { type: "message" } },
          ],
        }),
      )!,
    ),
  ).toBe("hold");
});

const state = (
  data: OrchestrationV2ThreadProjection,
  status: EnvironmentThreadState["status"] = "live",
) =>
  AsyncResult.success<EnvironmentThreadState>({
    ...EMPTY_ENVIRONMENT_THREAD_STATE,
    data: Option.some(data),
    status,
  });
it("環境相異但對話編號相同也各自播放，減少動態效果只顯示代表畫格，重連不補播成功", async () => {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  const local = Atom.make(state(v2Projection));
  const remote = Atom.make(state(projection("running", { turnItems: [command] })));
  const details = createEnvironmentThreadDetailAtoms((id) => (id === "local" ? local : remote));
  const view = (id: string) =>
    rightSeatAtom(details, { environmentId: EnvironmentId.make(id), threadId: v2ThreadId }, true);
  const a = view("local"),
    b = view("remote");
  const offA = registry.mount(a),
    offB = registry.mount(b);
  try {
    expect(registry.get(a)?.motion).toBe("idle");
    expect(registry.get(b)).toEqual({ motion: "coding", row: 2, column: 8 });
    registry.set(local, state(projection("running")));
    expect(registry.get(a)?.motion).toBe("takeoff");
    await vi.advanceTimersByTimeAsync(2201);
    expect(registry.get(a)?.motion).toBe("thinking");
    registry.set(remote, state(projection("running"), "cached"));
    expect(registry.get(b)).toBeNull();
    registry.set(remote, state(projection("completed")));
    expect(registry.get(b)?.motion).toBe("idle");
    registry.set(local, state(projection("completed")));
    expect(registry.get(a)?.motion).toBe("done");
    await vi.advanceTimersByTimeAsync(3601);
    expect(registry.get(a)?.motion).toBe("idle");
    expect(registry.get(b)?.motion).toBe("idle");
  } finally {
    offA();
    offB();
    registry.dispose();
    vi.useRealTimers();
  }
});

it("每個動作最多播一輪，起飛會被待回覆與失敗立即打斷", async () => {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  const source = Atom.make(state(v2Projection));
  const seat = rightSeatAtom(
    createEnvironmentThreadDetailAtoms(() => source),
    { environmentId: EnvironmentId.make("local"), threadId: v2ThreadId },
    false,
  );
  const seen: number[] = [];
  const unmount = registry.subscribe(
    seat,
    (frame) => {
      if (frame) seen.push(frame.column);
    },
    { immediate: true },
  );
  try {
    await vi.advanceTimersByTimeAsync(6400);
    expect(seen).toEqual(Array.from({ length: 16 }, (_, i) => i));
    registry.set(source, state(projection("starting")));
    expect(registry.get(seat)?.motion).toBe("takeoff");
    registry.set(source, state(projection("running", { runtimeRequests: [request] })));
    expect(registry.get(seat)?.motion).toBe("hold");
    registry.set(
      source,
      state(
        projection("waiting", {
          runtimeRequests: [{ ...request, status: "resolved", decision: "acceptAlways" }],
        }),
      ),
    );
    expect(registry.get(seat)?.motion).toBe("idle");
    registry.set(
      source,
      state(
        projection("running", {
          runtimeRequests: [{ ...request, status: "resolved", decision: "acceptAlways" }],
        }),
      ),
    );
    expect(registry.get(seat)?.motion).toBe("takeoff");
    registry.set(source, state(projection("failed")));
    expect(registry.get(seat)?.motion).toBe("idle");
    await vi.advanceTimersByTimeAsync(6400);
    expect(registry.get(seat)).toEqual({ motion: "idle", row: 0, column: 15 });
  } finally {
    unmount();
    registry.dispose();
    vi.useRealTimers();
  }
});
