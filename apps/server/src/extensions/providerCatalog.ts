import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ExtensionStore } from "./ExtensionStore.ts";
import { serverExtensions } from "./index.ts";

// Project every read, including direct refresh replies. Never persist a filtered list as discovery.
export const layer = Layer.effect(
  ProviderRegistry,
  Effect.gen(function* () {
    const registry = yield* ProviderRegistry;
    const store = yield* ExtensionStore;
    const extensions = yield* Effect.forEach(
      serverExtensions.list("providerCatalog"),
      ({ id, contribution }) => Effect.map(contribution, (catalog) => ({ id, ...catalog })),
    );
    const apply = (providers: ReadonlyArray<ServerProvider>) =>
      extensions.reduce(
        (current, { id, apply }) => (store.isEnabled(id) ? apply(current) : current),
        providers,
      );
    const getProviders = Effect.map(registry.getProviders, apply);
    const invalidations = Stream.mergeAll(
      extensions.map(({ id, changes }) =>
        Stream.zipLatestWith(
          changes,
          store.changes.pipe(
            Stream.map(() => store.isEnabled(id)),
            Stream.changes,
          ),
          () => undefined,
        ),
      ),
      { concurrency: "unbounded" },
    );
    return ProviderRegistry.of({
      ...registry,
      getProviders,
      refresh: Function.flow(registry.refresh, Effect.map(apply)),
      refreshInstance: Function.flow(registry.refreshInstance, Effect.map(apply)),
      reloadSecretsAndRefresh: Function.flow(registry.reloadSecretsAndRefresh, Effect.map(apply)),
      rebuildMissingAndRefresh: Effect.map(registry.rebuildMissingAndRefresh, apply),
      applySecretAndRefresh: Function.flow(registry.applySecretAndRefresh, Effect.map(apply)),
      refreshWorkspaceSnapshot: Function.flow(registry.refreshWorkspaceSnapshot, Effect.map(apply)),
      refreshAfterUpdate: Function.flow(registry.refreshAfterUpdate, Effect.map(apply)),
      setProviderMaintenanceActionState: Function.flow(
        registry.setProviderMaintenanceActionState,
        Effect.map(apply),
      ),
      streamChanges: Stream.merge(registry.streamChanges, invalidations).pipe(
        Stream.mapEffect(() => getProviders),
      ),
    });
  }),
);
