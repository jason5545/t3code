import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { rightSeatAtom } from "@t3tools/client-runtime/state/right-seat";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { SettingsSwitchRow } from "../features/settings/components/SettingsSwitchRow";
import { useAppActive, useReduceMotionEnabled } from "../lib/appState";
import { mobilePreferencesAtom, saveMobilePreferences } from "../state/preferences";
import { environmentThreadDetails } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";

const enabledAtom = Atom.make((get) => {
  const result = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(result) ? result.value.showRightSeat !== false : null;
});

export function RightSeatSetting() {
  const gt = useGT();
  const enabled = useAtomValue(enabledAtom);
  const save = useAtomCommand(saveMobilePreferences);
  return (
    <SettingsSwitchRow
      label={gt`Show Right Seat in the current thread`}
      value={enabled === true}
      disabled={enabled === null}
      onValueChange={(showRightSeat) => void save({ showRightSeat })}
    />
  );
}

export function RightSeat({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const enabled = useAtomValue(enabledAtom);
  const active = useAppActive();
  const focused = useIsFocused();
  const reduced = useReduceMotionEnabled();
  return enabled && active && focused ? (
    <Sprite
      key={scopedThreadKey(threadRef) + String(reduced)}
      threadRef={threadRef}
      reduced={reduced}
    />
  ) : null;
}

const size = 40;
function Sprite({
  threadRef,
  reduced,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly reduced: boolean;
}) {
  const [seat] = useState(() => rightSeatAtom(environmentThreadDetails, threadRef, reduced));
  const frame = useAtomValue(seat);
  if (!frame) return null;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, overflow: "hidden", alignSelf: "center" }}
    >
      <Image
        source={require("@t3tools/shared/right-seat.webp")}
        contentFit="fill"
        style={{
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
