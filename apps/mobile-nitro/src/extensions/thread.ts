import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { builtInExtension } from "@t3tools/shared/builtInExtensions";
import { createExtensionHost } from "@t3tools/shared/extensions";
import {
  createExtensionSlot,
  type SlotComponents,
} from "../../../mobile/src/extensions/ExtensionSlot.tsx";
import { RightSeat, RightSeatSetting } from "./RightSeat.tsx";

interface ThreadSlots {
  readonly "thread.accessory": { readonly threadRef: ScopedThreadRef };
  readonly "settings.appearance": object;
}

export const ThreadSlot = createExtensionSlot(
  createExtensionHost<SlotComponents<ThreadSlots>>([
    {
      ...builtInExtension("right-seat"),
      contributes: { "thread.accessory": [RightSeat], "settings.appearance": [RightSeatSetting] },
    },
  ]),
);
