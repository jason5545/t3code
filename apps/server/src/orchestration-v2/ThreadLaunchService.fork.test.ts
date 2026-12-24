// oxlint-disable t3code/no-mock-soup-in-tests -- Fork test from before the rule; it stubs only the services the fork code reads.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EphemeralThreads from "./EphemeralThreads.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const projectId = ProjectId.make("project:scratch-launch");
const ompInstance = ProviderInstanceId.make("omp");
const localModel = { instanceId: ompInstance, model: "omlx/local-model" } as const;

const ompAdapter = {
  instanceId: ompInstance,
  driver: ProviderDriverKind.make("pi"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in launch tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const fakeInstance = {
  instanceId: ompInstance,
  driverKind: "pi",
  snapshot: {
    getSnapshot: Effect.succeed({
      models: [
        { slug: localModel.model, name: "local", isCustom: false, local: true, capabilities: null },
      ],
    }),
  },
} as unknown as ProviderInstance;

function makeHarness(scratchRoot: string, baseDir: string) {
  const layerDatabase = SqlitePersistence.layerMemory;
  const ompSettings = {
    [ompInstance]: { driver: "pi", enabled: true, config: { binaryPath: "omp" } },
  } as const;
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "ephemeral-launch" },
    ProviderAdapterRegistry.layerFromAdapters([ompAdapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: { providerInstances: ompSettings },
    },
  );
  const layerSettings = ServerSettings.layerTest({ providerInstances: ompSettings });
  const layerReceipts = CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase));
  const layerStores = Layer.mergeAll(
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
    ProjectStore.layer,
    EffectOutbox.layer,
  ).pipe(Layer.provideMerge(layerDatabase));
  const layerEphemeral = Layer.fresh(EphemeralThreads.layer).pipe(
    // Ahead of the harness, which brings its own ServerConfig and so its own Scratch folder.
    Layer.provide(ServerConfig.layerTest(baseDir, baseDir)),
    Layer.provide(
      Layer.mergeAll(
        layerOrchestrator,
        layerStores,
        layerSettings,
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
          getInstance: (instanceId) =>
            Effect.succeed(instanceId === ompInstance ? fakeInstance : undefined),
        }),
      ),
    ),
    Layer.provide(NodeServices.layer),
  );
  // The harness builds these layers too, with its own settings and Scratch folder: fresh copies.
  const layerThreadManagement = Layer.fresh(ThreadManagement.layer).pipe(
    Layer.provide(layerEphemeral),
    Layer.provide(layerSettings),
    Layer.provide(layerOrchestrator),
    Layer.provide(layerReceipts),
  );
  const generateThreadTitle = vi.fn(() => Effect.succeed({ title: "Generated title" }));
  const folderTexts: Array<string> = [];
  const project = {
    id: projectId,
    title: "No project",
    workspaceRoot: scratchRoot,
    repositoryIdentity: null,
    faviconPath: null,
    defaultModelSelection: localModel,
    defaultThreadEnvMode: null,
    scripts: [],
    createdAt: "2026-10-25T00:00:00.000Z",
    updatedAt: "2026-10-25T00:00:00.000Z",
    deletedAt: null,
  } as const;
  const layerExternal = Layer.mergeAll(
    WorktreeSetupTracker.layer,
    Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({ get: () => Effect.succeed(null) }),
    Layer.mock(TerminalManager.TerminalManager)({ close: () => Effect.void }),
    Layer.mock(CheckpointStore.CheckpointStore)({ isGitRepository: () => Effect.succeed(true) }),
    Layer.mock(ProjectService.ProjectService)({
      getById: (id) => Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
    }),
    Layer.mock(GitWorkflow.GitWorkflowService)({}),
    Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
      runForThread: () => Effect.succeed({ status: "no-script" as const }),
    }),
    Layer.mock(TextGeneration.TextGeneration)({ generateThreadTitle }),
    layerSettings,
    ProviderRegistryMock.layer(),
    Layer.mock(TaskFolders.TaskFolders)({ plan: () => Effect.succeed(null) }),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: (id) => Effect.succeed(id === projectId),
      folderForThread: (input) =>
        Effect.sync(() => {
          folderTexts.push(input.text);
          return Option.some(`${scratchRoot}/2026-10-25-${input.threadId}`);
        }),
    }),
  );
  const layerLaunch = Layer.fresh(ThreadLaunch.layer).pipe(
    Layer.provide(
      Layer.mergeAll(
        layerExternal,
        layerReceipts,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
        layerOrchestrator,
        layerStores,
        NodeServices.layer,
        // Last, so it wins over the harness's own thread management.
        layerThreadManagement,
      ),
    ),
  );
  return {
    layer: Layer.mergeAll(layerLaunch, layerThreadManagement, layerStores),
    generateThreadTitle,
    folderTexts,
  };
}

it.effect("titles an ephemeral thread from its first line without the title model", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ephemeral-launch-" });
    const scratchRoot = `${baseDir}/scratch`;
    const harness = makeHarness(scratchRoot, baseDir);
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      yield* Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
        projects.apply({
          sequence: 0,
          eventId: EventId.make("created:scratch-launch"),
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: "2026-10-25T00:00:00.000Z",
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.created",
          payload: {
            projectId,
            title: "No project",
            workspaceRoot: scratchRoot,
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-10-25T00:00:00.000Z",
            updatedAt: "2026-10-25T00:00:00.000Z",
          },
        }),
      );

      const launched = yield* launches.launch({
        commandId: CommandId.make("ephemeral-launch"),
        threadId: ThreadId.make("thread:ephemeral-launch"),
        projectId,
        title: "A title the client derived",
        generateTitle: true,
        modelSelection: localModel,
        runtimeMode: "approval-required",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId: MessageId.make("ephemeral-launch:message"),
          text: "\n  Private  question about something\nwith a second line",
          attachments: [],
        },
        createdBy: "user",
        creationSource: "web",
        ephemeral: true,
      });

      const thread = (yield* threads.getThreadProjection(launched.threadId)).thread;
      assert.equal(thread.title, "Private question about something");
      assert.isTrue(thread.ephemeral);
      assert.isUndefined(thread.titleRegeneration);
      assert.deepEqual(harness.folderTexts, [""]);
      assert.isFalse(
        (yield* outbox.listByCommandId(CommandId.make("ephemeral-launch:initial-message"))).some(
          (effect) => effect.request.type === "thread-title.generate",
        ),
      );

      const followUp = CommandId.make("ephemeral-follow-up");
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: followUp,
        threadId: launched.threadId,
        messageId: MessageId.make("ephemeral-follow-up:message"),
        text: "Another private line",
        titleSeed: "Another private line",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
      assert.isFalse(
        (yield* outbox.listByCommandId(followUp)).some(
          (effect) => effect.request.type === "thread-title.generate",
        ),
      );
      const regenerate = yield* Effect.flip(
        threads.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("ephemeral-regenerate"),
          threadId: launched.threadId,
          regenerateTitle: true,
        }),
      );
      assert.equal(regenerate._tag, "OrchestratorCommandRejectedError");
      assert.equal(harness.generateThreadTitle.mock.calls.length, 0);
      assert.equal(
        (yield* threads.getThreadProjection(launched.threadId)).thread.title,
        "Private question about something",
      );
    }).pipe(Effect.provide(harness.layer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
