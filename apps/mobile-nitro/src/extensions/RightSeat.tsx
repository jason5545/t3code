import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { rightSeatAtom } from "@t3tools/client-runtime/state/right-seat";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import sheet from "@t3tools/shared/right-seat.webp";
import { msg } from "gt-i18n";
import { Image, View } from "nitro-ui-renderer";
import { useState, useSyncExternalStore } from "react";
import { ToggleRow } from "../features/settings/controls.tsx";
import { useMessages } from "../i18n/messages.ts";
import { onAppStateChange, currentAppState } from "../platform/deviceSignals.ts";
import { t3Platform } from "../platform/native.ts";
import { useIsFocused } from "../lib/screenState.ts";
import { preferencesAtom, preferencesLoadedAtom, savePreferences } from "../state/preferences.ts";
import { environmentThreadDetails } from "../state/threads.ts";

export function RightSeatSetting() {
  const m = useMessages();
  const loaded = useAtomValue(preferencesLoadedAtom);
  const enabled = useAtomValue(preferencesAtom).showRightSeat !== false;
  return (
    <ToggleRow
      title={m(msg("Show Right Seat in the current thread"))}
      value={loaded ? enabled : null}
      onChange={(showRightSeat) => void savePreferences({ showRightSeat })}
    />
  );
}

export function RightSeat({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const enabled = useAtomValue(preferencesAtom).showRightSeat !== false;
  const loaded = useAtomValue(preferencesLoadedAtom);
  const active = useSyncExternalStore(onAppStateChange, currentAppState) === "active";
  const focused = useIsFocused();
  return loaded && enabled && active && focused ? (
    <LiveSeat key={scopedThreadKey(threadRef)} threadRef={threadRef} />
  ) : null;
}

const size = 40;
function LiveSeat({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const [seat] = useState(() =>
    rightSeatAtom(environmentThreadDetails, threadRef, t3Platform().getReduceMotion()),
  );
  const frame = useAtomValue(seat);
  if (!frame) return null;
  return (
    <View layout={{ width: size, height: size, overflow: "hidden", alignSelf: "center" }}>
      <Image
        image={sheet}
        resizeMode="contain"
        layout={{
          position: "absolute",
          left: -size * frame.column,
          top: -size * frame.row,
          width: size * 16,
          height: size * 6,
        }}
      />
    </View>
  );
}
