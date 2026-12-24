import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { rightSeatAtom } from "@t3tools/client-runtime/state/right-seat";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import sheet from "@t3tools/shared/right-seat.webp";
import { use, useState, useSyncExternalStore } from "react";
import { HiddenThreadContext } from "../components/chat/backgroundThread";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { environmentThreadDetails } from "../state/threads";

function subscribe(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}
const visible = () => !document.hidden;

export function RightSeat({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const shown = useSyncExternalStore(subscribe, visible);
  const hidden = use(HiddenThreadContext);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  return shown && !hidden ? (
    <Sprite
      key={scopedThreadKey(threadRef) + String(reduced)}
      threadRef={threadRef}
      reduced={reduced}
    />
  ) : null;
}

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
    <span
      aria-hidden="true"
      data-right-seat={frame.motion}
      className="pointer-events-none mr-4 block size-9 shrink-0 select-none sm:mr-9 sm:size-11"
      style={{
        backgroundImage: `url("${sheet}")`,
        backgroundSize: "1600% 600%",
        backgroundPosition: `${(frame.column / 15) * 100}% ${frame.row * 20}%`,
      }}
    />
  );
}
