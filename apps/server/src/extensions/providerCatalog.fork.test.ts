import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { ServerConfig } from "../config.ts";
import { ProviderRegistry, resolveTurnSelection } from "../provider/ProviderRegistry.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ExtensionStore from "./ExtensionStore.ts";
import * as ProviderCatalog from "./providerCatalog.ts";

const level = (id: string) => ({ id, label: id });
const source: ServerProvider = {
  instanceId: ProviderInstanceId.make("second"),
  driver: ProviderDriverKind.make("pi"),
  enabled: true,
  installed: true,
  version: "19.8.15",
  status: "ready",
  auth: { status: "authenticated", label: "OMP" },
  checkedAt: "2026-12-28T00:00:00.000Z",
  slashCommands: [],
  skills: [],
  models: [
    {
      slug: "local/example",
      name: "Example",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "thinking",
            label: "Thinking",
            type: "select",
            options: [level("off"), level("low"), level("high")],
          },
        ],
      },
    },
  ],
};
const layer = (providers = ProviderRegistryMock.layer([source])) =>
  ProviderCatalog.layer.pipe(
    Layer.provide(providers),
    Layer.provideMerge(ExtensionStore.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-thinking-" })),
    Layer.provide(FetchHttpClient.layer),
    Layer.provideMerge(NodeServices.layer),
  );
const choices = (providers: ReadonlyArray<ServerProvider>) => {
  const option = providers[0]?.models[0]?.capabilities?.optionDescriptors?.[0];
  return option?.type === "select" ? [option.options.map((o) => o.id), option.currentValue] : [];
};

it.effect(
  "applies only supported thinking rules live and restores discovery without another probe",
  () =>
    Effect.gen(function* () {
      const registry = yield* ProviderRegistry;
      const store = yield* ExtensionStore.ExtensionStore;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = path.join((yield* ServerConfig).stateDir, "thinking-levels.json");
      const updates = yield* Stream.toQueue(registry.streamChanges, { capacity: "unbounded" });
      const disabled = choices([source]);
      assert.deepEqual(choices(yield* Queue.take(updates)), disabled);
      const rule = {
        instanceId: source.instanceId,
        model: "local/example",
        levels: ["off", "high"],
        defaultLevel: "high",
      };
      const save = Effect.fnUntraced(function* (value: string) {
        yield* fs.writeFileString(file + ".tmp", value);
        yield* fs.rename(file + ".tmp", file);
        yield* TestClock.adjust("31 seconds");
      });
      const enabled = [["off", "high"], "high"];
      yield* save(JSON.stringify([rule]));
      assert.deepEqual(choices(yield* Queue.take(updates)), enabled);
      assert.deepEqual(choices(yield* registry.refreshInstance(source.instanceId)), enabled);
      const [provider] = yield* registry.getProviders;
      const selection = { instanceId: source.instanceId, model: rule.model };
      const pick = (value: string) => ({ ...selection, options: [{ id: "thinking", value }] });
      assert.deepEqual(resolveTurnSelection(provider, selection), pick("high"));
      assert.deepEqual(resolveTurnSelection(provider, pick("low")), pick("high"));
      assert.deepEqual(resolveTurnSelection(provider, pick("off")), pick("off"));
      for (const invalid of ["{", JSON.stringify([{ ...rule, levels: ["high", "max"] }])]) {
        yield* save(invalid);
        assert.deepEqual(choices(yield* registry.getProviders), enabled);
      }
      for (const on of [false, true]) {
        yield* store.handle({ action: "setEnabled", id: "thinking-rules", enabled: on });
        assert.deepEqual(choices(yield* Queue.take(updates)), on ? enabled : disabled);
      }
      yield* fs.remove(file);
      yield* TestClock.adjust("31 seconds");
      assert.deepEqual(choices(yield* Queue.take(updates)), disabled);
    }).pipe(Effect.scoped, Effect.provide(layer())),
);

it.effect(
  "rechecks pending rules on discovery and keeps a last good rule during a failed probe",
  () =>
    Effect.gen(function* () {
      const raw = yield* SubscriptionRef.make<ReadonlyArray<ServerProvider>>([source]);
      const dynamic = Layer.effect(
        ProviderRegistry,
        Effect.map(ProviderRegistry, (base) =>
          ProviderRegistry.of({
            ...base,
            getProviders: SubscriptionRef.get(raw),
            streamChanges: SubscriptionRef.changes(raw),
          }),
        ),
      ).pipe(Layer.provide(ProviderRegistryMock.layer()));
      yield* Effect.gen(function* () {
        const registry = yield* ProviderRegistry;
        const fs = yield* FileSystem.FileSystem;
        const file = (yield* Path.Path).join(
          (yield* ServerConfig).stateDir,
          "thinking-levels.json",
        );
        const rule = {
          instanceId: source.instanceId,
          model: "local/example",
          levels: ["off", "xhigh"],
          defaultLevel: "xhigh",
        };
        yield* fs.writeFileString(file, JSON.stringify([rule]));
        yield* TestClock.adjust("31 seconds");
        assert.deepEqual(choices(yield* registry.getProviders), choices([source]));
        const fresh = {
          ...source,
          models: source.models.map((model) => ({
            ...model,
            capabilities: {
              optionDescriptors: [
                {
                  id: "thinking",
                  label: "Thinking",
                  type: "select" as const,
                  options: [level("off"), level("low"), level("xhigh")],
                },
              ],
            },
          })),
        };
        const changes = yield* Stream.toQueue(
          registry.streamChanges.pipe(
            Stream.filter((providers) => choices(providers)[1] === "xhigh"),
          ),
          { capacity: "unbounded" },
        );
        yield* SubscriptionRef.set(raw, [fresh]);
        assert.deepEqual(choices(yield* Queue.take(changes)), [["off", "xhigh"], "xhigh"]);
        yield* SubscriptionRef.set(raw, [{ ...fresh, auth: { status: "unknown" } }]);
        yield* fs.writeFileString(
          file,
          JSON.stringify([{ ...rule, levels: ["off", "max"], defaultLevel: "max" }]),
        );
        yield* TestClock.adjust("31 seconds");
        assert.deepEqual(choices(yield* registry.getProviders), [["off", "xhigh"], "xhigh"]);
        yield* SubscriptionRef.set(raw, [source]);
        assert.deepEqual(choices(yield* registry.getProviders), [["off"], "off"]);
      }).pipe(Effect.provide(layer(dynamic)));
    }).pipe(Effect.scoped),
);
