import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { builtInExtension } from "@t3tools/shared/builtInExtensions";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { ServerConfig } from "../config.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import type { ServerExtension } from "./points.ts";

const FILE = "thinking-levels.json";
const Rule = Schema.Struct({
  instanceId: Schema.NonEmptyString,
  model: Schema.NonEmptyString,
  levels: Schema.NonEmptyArray(Schema.NonEmptyString),
  defaultLevel: Schema.NonEmptyString,
});
type Rule = typeof Rule.Type;
const decodeRules = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Rule).check(Schema.isMaxLength(256))),
  { onExcessProperty: "error" },
);

function thinking(model: ServerProviderModel) {
  return model.capabilities?.optionDescriptors?.find(
    (option) => option.id === "thinking" && option.type === "select",
  );
}

function valid(rules: ReadonlyArray<Rule>) {
  const seen = new Set<string>();
  for (const rule of rules) {
    const key = JSON.stringify([rule.instanceId, rule.model]);
    if (
      seen.has(key) ||
      !rule.levels.includes(rule.defaultLevel) ||
      new Set(rule.levels).size !== rule.levels.length
    )
      return false;
    seen.add(key);
  }
  return true;
}

function supported(rule: Rule, providers: ReadonlyArray<ServerProvider>) {
  const provider = providers.find((p) => p.instanceId === rule.instanceId);
  if (provider?.driver !== "pi") return false;
  const model = provider.models.find((m) => m.slug === rule.model);
  const descriptor = model && thinking(model);
  return (
    descriptor?.type === "select" &&
    rule.levels.every((level) => descriptor.options.some((choice) => choice.id === level))
  );
}

function project(provider: ServerProvider, rules: ReadonlyArray<Rule>): ServerProvider {
  if (provider.driver !== "pi") return provider;
  const targets = new Map(
    rules
      .filter((rule) => rule.instanceId === provider.instanceId)
      .map((rule) => [rule.model, rule]),
  );
  if (targets.size === 0) return provider;
  const apply = (model: ServerProviderModel): ServerProviderModel => {
    const rule = targets.get(model.slug);
    if (!rule || !model.capabilities) return model;
    const descriptor = thinking(model);
    if (descriptor?.type !== "select") return model;
    const options = descriptor.options.filter((o) => rule.levels.includes(o.id));
    if (options.length === 0) return model;
    const selected =
      options.find((choice) => choice.id === rule.defaultLevel) ??
      options.find((choice) => choice.isDefault) ??
      options[0];
    if (!selected) return model;
    const optionDescriptors = model.capabilities.optionDescriptors?.map((option) =>
      option === descriptor
        ? {
            ...descriptor,
            options: options.map((choice) => ({
              ...choice,
              isDefault: choice.id === selected.id,
            })),
            currentValue: selected.id,
          }
        : option,
    );
    return { ...model, capabilities: { ...model.capabilities, optionDescriptors } };
  };
  return {
    ...provider,
    models: provider.models.map(apply),
    ...(provider.workspaceSnapshots
      ? {
          workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) =>
            snapshot.models ? { ...snapshot, models: snapshot.models.map(apply) } : snapshot,
          ),
        }
      : {}),
  };
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const registry = yield* ProviderRegistry;
  const { stateDir } = yield* ServerConfig;
  const file = path.join(stateDir, FILE);
  const current = yield* SubscriptionRef.make<ReadonlyArray<Rule>>([]);
  const read = Effect.gen(function* () {
    const info = yield* fs.lstat(file);
    if (info.type !== "File" || info.size > 65536n) return Option.none<ReadonlyArray<Rule>>();
    return decodeRules(yield* fs.readFileString(file));
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        error.reason._tag === "NotFound"
          ? Option.some<ReadonlyArray<Rule>>([])
          : Option.none<ReadonlyArray<Rule>>(),
      ),
    ),
  );
  let requested: ReadonlyArray<Rule> = [];
  let warned = false;
  const warn = Effect.fnUntraced(function* () {
    if (warned) return;
    warned = true;
    yield* Effect.logWarning(
      "Ignoring invalid thinking-levels.json rules. Keeping previous choices where available.",
    );
  });
  const reload = Effect.fn("ThinkingRules.reload")(function* (readFile: boolean) {
    if (readFile) {
      const next = yield* read;
      if (Option.isNone(next) || !valid(next.value)) return yield* warn();
      requested = next.value;
    }
    const previous = yield* SubscriptionRef.get(current);
    if (requested.length === 0 && previous.length === 0) return;
    const providers = yield* registry.getProviders;
    // The first list can be a stale cache. Reconsider pending rules after every discovery,
    // without letting one bad entry discard this model's last good rule or its neighbours.
    const active: Array<Rule> = [];
    let rejected = false;
    for (const rule of requested) {
      if (supported(rule, providers)) {
        active.push(rule);
      } else {
        rejected = true;
        const last = previous.find(
          (entry) => entry.instanceId === rule.instanceId && entry.model === rule.model,
        );
        if (last) active.push(last);
      }
    }
    if (rejected) yield* warn();
    else warned = false;
    if (!Equal.equals(active, previous)) yield* SubscriptionRef.set(current, active);
  });

  yield* reload(true);
  // Watch the directory for atomic replacements. A slow fallback covers dropped events on macOS.
  yield* fs.watch(stateDir).pipe(
    Stream.filter((event) => path.basename(event.path) === FILE),
    Stream.ignoreCause({ log: true }),
    Stream.merge(Stream.tick(Duration.seconds(30))),
    Stream.debounce(Duration.millis(100)),
    Stream.as(true),
    Stream.merge(registry.streamChanges.pipe(Stream.as(false))),
    Stream.runForEach(reload),
    Effect.forkScoped,
  );
  return {
    apply: (providers: ReadonlyArray<ServerProvider>) => {
      const rules = SubscriptionRef.getUnsafe(current);
      return rules.length === 0 ? providers : providers.map((provider) => project(provider, rules));
    },
    changes: SubscriptionRef.changes(current),
  };
});

export const thinkingRules: ServerExtension = {
  ...builtInExtension("thinking-rules"),
  contributes: { providerCatalog: [make] },
};
