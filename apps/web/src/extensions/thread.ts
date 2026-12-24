import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { builtInExtension } from "@t3tools/shared/builtInExtensions";
import { createExtensionHost } from "@t3tools/shared/extensions";
import { createExtensionSlot, type SlotComponents } from "./ExtensionSlot";
import { RightSeat } from "./RightSeat";

interface ThreadSlots {
  readonly "thread.header": { readonly threadRef: ScopedThreadRef };
}

export const ThreadSlot = createExtensionSlot(
  createExtensionHost<SlotComponents<ThreadSlots>>([
    {
      ...builtInExtension("right-seat"),
      contributes: { "thread.header": [RightSeat] },
    },
  ]),
);
