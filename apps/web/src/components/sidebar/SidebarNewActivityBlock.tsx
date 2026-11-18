import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { memo, useState } from "react";

import { formatRelativeTimeLabel } from "../../timestampFormat";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { ProjectFavicon } from "../ProjectFavicon";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";

/**
 * custom: the time of a thread's newest agent message the user has not seen, or null. A missing
 * visit means the user never opened the thread, which stays out like other unread markers.
 */
function unseenMessageAt(
  thread: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
): string | null {
  const message = thread.source.latestVisibleMessage;
  if (message === null || message.role === "user" || !lastVisitedAt) return null;
  const messageAt = String(message.updatedAt);
  const seen = Date.parse(lastVisitedAt);
  const at = Date.parse(messageAt);
  if (Number.isNaN(at)) return null;
  return Number.isNaN(seen) || at > seen ? messageAt : null;
}

/** custom: unsettled threads with a new agent message since the user last opened them. */
export const SidebarNewActivityBlock = memo(function SidebarNewActivityBlock(props: {
  threads: ReadonlyArray<EnvironmentThreadShell>;
  routeThreadKey: string | null;
  projectByKey: ReadonlyMap<string, EnvironmentProject>;
  projectDisplayNameByKey: ReadonlyMap<string, string>;
  onNavigate: (threadRef: ScopedThreadRef) => void;
}) {
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const [expanded, setExpanded] = useState(true);
  const rows = props.threads
    .flatMap((thread) => {
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      if (key === props.routeThreadKey) return [];
      const lastVisitedAt = resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        localLastVisitedAtById[key],
      );
      const at = unseenMessageAt(thread, lastVisitedAt);
      return at === null ? [] : [{ key, thread, at }];
    })
    .sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
  if (rows.length === 0) return null;
  return (
    <>
      <li className="mx-0.5 list-none" data-testid="sidebar-new-activity-header">
        <CollapsibleSectionHeader
          expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          accessory={<span className="font-normal tabular-nums">{rows.length}</span>}
        >
          New
        </CollapsibleSectionHeader>
      </li>
      {expanded
        ? rows.map(({ key, thread, at }) => {
            const projectKey = `${thread.environmentId}:${thread.projectId}`;
            const project = props.projectByKey.get(projectKey) ?? null;
            return (
              <li key={key} className="list-none py-0.5">
                <button
                  type="button"
                  data-testid="sidebar-new-activity-row"
                  aria-label={[
                    thread.title,
                    props.projectDisplayNameByKey.get(projectKey),
                    "new reply",
                  ]
                    .filter(Boolean)
                    .join(", ")}
                  className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-(--sidebar-row-content-inset) py-1 text-left text-sm text-sidebar-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => props.onNavigate(scopeThreadRef(thread.environmentId, thread.id))}
                >
                  {project ? (
                    <ProjectFavicon project={project} className="size-4 shrink-0" />
                  ) : null}
                  <span className="min-w-0 flex-1 truncate">{thread.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {formatRelativeTimeLabel(at)}
                  </span>
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-info" />
                </button>
              </li>
            );
          })
        : null}
      <li aria-hidden className="mx-2.5 my-1.5 h-px list-none bg-sidebar-border/60" />
    </>
  );
});
