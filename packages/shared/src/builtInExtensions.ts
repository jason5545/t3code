import type { ExtensionInfo } from "./extensions.ts";

/**
 * The extensions this build carries (patches.md "Extension system"). They can be turned off
 * but not removed; one marked `required` cannot be turned off, because the rest of its
 * feature depends on it.
 */
export interface BuiltInExtension extends ExtensionInfo {
  readonly description: string;
  readonly required?: true;
}

const BUILT_IN = {
  "owner-machine-calls": {
    title: "Calls to your other machines",
    description:
      "The t3_machine_call tool, which lets agents use T3 tools on your other machines. Changes apply after the server restarts.",
    patch: 22,
  },
  "tailnet-suggestions": {
    title: "Tailnet server suggestions",
    description:
      "Servers found on your tailnet, offered when you add an environment. The mobile app keeps showing them.",
    patch: 7,
  },
  "right-seat": {
    title: "Right Seat",
    description: "Show a companion in the current thread that follows the agent’s activity.",
    patch: 38,
  },
  "summarized-update-badge": {
    title: "Summary badge",
    description: "Marks a Claude update that is the provider's summary, not the agent's words.",
    patch: 16,
  },
  "ephemeral-thread-watcher": {
    title: "Ephemeral thread watcher",
    description: "Keeps ephemeral threads out of this device's storage and window title.",
    patch: 11,
    required: true,
  },
  "memory-triggers": {
    title: "Memory triggers",
    description:
      "Sends a one-line hint of a saved memory whose triggers match the message or a tool call, and the memory_trigger_test tool that checks triggers against past conversations.",
    patch: 35,
  },
  "thinking-rules": {
    title: "Thinking levels",
    description:
      "Apply changes to thinking-levels.json immediately. Limit Pi and OMP choices to supported levels and set the default shown in the picker.",
    patch: 40,
  },
  "extension-manager": {
    title: "Extension manager",
    description: "This list, and loading the extensions you install.",
    patch: 30,
    required: true,
  },
} as const satisfies Record<string, Omit<BuiltInExtension, "id">>;

export type BuiltInExtensionId = keyof typeof BUILT_IN;

export const builtInExtension = (id: BuiltInExtensionId): BuiltInExtension => ({
  id,
  ...BUILT_IN[id],
});

export const BUILT_IN_EXTENSIONS: ReadonlyArray<BuiltInExtension> = Object.keys(BUILT_IN).map(
  (id) => builtInExtension(id as BuiltInExtensionId),
);
