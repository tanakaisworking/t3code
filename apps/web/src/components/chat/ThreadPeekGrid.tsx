import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useShallow } from "zustand/react/shallow";

import { type RightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import ThreadPeekPane from "./ThreadPeekPane";

type ThreadSurface = Extract<RightPanelSurface, { kind: "thread" }>;

/** custom: every thread opened beside the host, side by side, so several can be watched at once. */
export default function ThreadPeekGrid(props: {
  readonly hostRef: ScopedThreadRef;
  readonly onCloseSurface: (surface: RightPanelSurface) => void;
}) {
  const hostKey = scopedThreadKey(props.hostRef);
  const surfaces = useRightPanelStore(
    useShallow((state) =>
      (state.byThreadKey[hostKey]?.surfaces ?? []).filter(
        (surface): surface is ThreadSurface => surface.kind === "thread",
      ),
    ),
  );
  return (
    <div className="flex h-full min-h-0 overflow-x-auto">
      {surfaces.map((surface) => (
        <div
          key={surface.id}
          className="h-full min-w-[22rem] flex-1 border-r border-border last:border-r-0"
        >
          <ThreadPeekPane
            hostRef={props.hostRef}
            environmentId={surface.environmentId}
            threadId={surface.threadId}
            onClose={() => props.onCloseSurface(surface)}
          />
        </div>
      ))}
    </div>
  );
}
