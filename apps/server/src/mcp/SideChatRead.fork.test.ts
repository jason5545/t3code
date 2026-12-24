import { expect, it } from "@effect/vitest";
import { EnvironmentId, EventId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import { layerInProcessMcpServer, layerOrchestratorToolkit } from "./McpHttpServer.ts";
import { McpInvocationContext, type McpInvocationScope } from "./McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";

const layer = layerOrchestratorToolkit.pipe(
  Layer.provideMerge(layerInProcessMcpServer),
  Layer.provideMerge(makeMcpTestBaseLayer({ providerRegistry: ProviderRegistryMock.layer([]) })),
);
const here = EnvironmentId.make("env-local");
const codex = ProviderInstanceId.make("codex");
const clientInfo = { name: "side-chat-test", version: "1" };
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo,
  initializePayload: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo },
  getClient: Effect.die("unused"),
});
const at = (minute: number) => DateTime.makeUnsafe(`2026-01-01T00:0${minute}:00Z`);
const seed = Effect.fnUntraced(function* (
  name: string,
  parent?: ThreadId,
  kind: "side" | "fork" | "subagent" | "archived" | "deleted" = "side",
) {
  const store = yield* ProjectionStoreV2;
  const id = ThreadId.make(`thread:${name}`);
  const thread = idleThreadProjection(liveThreadShell(id)).thread;
  yield* store.apply({
    id: EventId.make(name),
    type: "thread.created",
    threadId: id,
    occurredAt: at(0),
    payload: {
      ...thread,
      title: name,
      archivedAt: kind === "archived" ? at(0) : null,
      deletedAt: kind === "deleted" ? at(0) : null,
      lineage: parent
        ? {
            parentThreadId: parent,
            rootThreadId: parent,
            relationshipToParent: kind === "subagent" ? "subagent" : "fork",
            sideChat: kind !== "fork" && kind !== "subagent",
          }
        : thread.lineage,
    },
  });
  return id;
});
const message = Effect.fnUntraced(function* (
  threadId: ThreadId,
  minute: number,
  createdBy: "user" | "agent",
) {
  const store = yield* ProjectionStoreV2;
  const stamp = at(minute);
  yield* store.apply({
    id: EventId.make("event-" + minute),
    type: "message.updated",
    threadId,
    providerInstanceId: codex,
    occurredAt: stamp,
    payload: {
      threadId,
      id: MessageId.make("msg-" + minute),
      createdBy,
      creationSource: createdBy === "user" ? "web" : "mcp",
      role: "user",
      runId: null,
      nodeId: null,
      text: "hi",
      attachments: [],
      streaming: false,
      createdAt: stamp,
      updatedAt: stamp,
    },
  });
});
const read = Effect.fnUntraced(function* (
  caller: ThreadId | null,
  threadId: string,
  environmentId?: string,
) {
  const server = yield* McpServer.McpServer;
  const scope: McpInvocationScope = {
    environmentId: here,
    requestNamespace: "side-test",
    issuedAt: 0,
    capabilities: new Set(["orchestration"]),
    thread: caller
      ? { threadId: caller, providerSessionId: "session", providerInstanceId: codex }
      : undefined,
    client: caller ? undefined : { sessionId: "external", label: "test", access: "full-access" },
  };
  const result = yield* server
    .callTool({
      name: "t3_thread_read",
      arguments: { threadId, ...(environmentId ? { environmentId } : {}) },
    })
    .pipe(
      Effect.provideService(McpInvocationContext, scope),
      Effect.provideService(McpSchema.McpServerClient, client),
    );
  return {
    data: result.structuredContent,
    text: result.content.map((c) => (c.type === "text" ? c.text : "")).join(""),
  };
});
it.layer(layer)("side chat reads", (it) => {
  it.effect("reads main from a side chat", () =>
    Effect.gen(function* () {
      const main = yield* seed("parent");
      const side = yield* seed("child", main);
      const direct = yield* read(side, main);
      expect(direct.data).toMatchObject({ thread: { threadId: main } });
      expect((yield* read(side, "main")).data).toEqual(direct.data);
    }),
  );
  it.effect("reads only the active side chat with the local environment", () =>
    Effect.gen(function* () {
      const main = yield* seed("root");
      const side = yield* seed("only", main);
      yield* seed("old", main, "archived");
      yield* seed("gone", main, "deleted");
      yield* seed("other", main, "fork");
      const direct = yield* read(main, side);
      expect(direct.data).toMatchObject({ thread: { threadId: side } });
      expect((yield* read(main, "side", here)).data).toEqual(direct.data);
    }),
  );
  it.effect("orders candidates by user input, ignoring later agent messages", () =>
    Effect.gen(function* () {
      const main = yield* seed("many");
      const a = yield* seed("alpha", main);
      const b = yield* seed("beta", main);
      yield* seed("empty", main);
      yield* message(a, 1, "user");
      yield* message(b, 2, "user");
      yield* message(a, 3, "agent");
      const { text } = yield* read(main, "side");
      expect(text).toMatch(/thread:beta.*00:02:00.*thread:alpha.*00:01:00.*thread:empty/s);
      expect(text).not.toContain("00:03:00");
    }),
  );
  it.effect("reports no side chat", () =>
    Effect.gen(function* () {
      expect((yield* read(yield* seed("alone"), "side")).text).toMatch(/no active side chat/i);
    }),
  );
  it.effect("rejects main from the main thread", () =>
    Effect.gen(function* () {
      expect((yield* read(yield* seed("wrong-main"), "main")).text).toMatch(/main thread.*side/i);
    }),
  );
  it.effect("rejects side from a side chat", () =>
    Effect.gen(function* () {
      const child = yield* seed("wrong-side", yield* seed("host"));
      expect((yield* read(child, "side")).text).toMatch(/side chat.*main/i);
    }),
  );
  it.effect("requires a thread caller and excludes subagents", () =>
    Effect.gen(function* () {
      const child = yield* seed("worker", yield* seed("owner"), "subagent");
      expect((yield* read(child, "main")).text).toMatch(/subagent/i);
      expect((yield* read(null, "side")).text).toMatch(/outside|not running|not bound/i);
    }),
  );
  it.effect("rejects both aliases before peer lookup, but still forwards IDs", () =>
    Effect.gen(function* () {
      const main = yield* seed("local");
      for (const alias of ["main", "side"])
        expect((yield* read(main, alias, "remote")).text).toMatch(
          /omit environmentId|local thread/i,
        );
      expect((yield* read(main, "thread:remote", "remote")).text).not.toMatch(
        /omit environmentId|local thread/i,
      );
    }),
  );
});
