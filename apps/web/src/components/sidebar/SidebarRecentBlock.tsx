import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { memo, useState } from "react";

import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { ProjectFavicon } from "../ProjectFavicon";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";

const COLLAPSED_ROW_COUNT = 10;

/**
 * custom: Codex-style recent items. Unsettled threads ordered by their latest message, so status
 * changes such as renames or pins do not reorder them; a dot marks an agent reply not yet seen.
 */
export const SidebarRecentBlock = memo(function SidebarRecentBlock(props: {
  threads: ReadonlyArray<EnvironmentThreadShell>;
  routeThreadKey: string | null;
  projectByKey: ReadonlyMap<string, EnvironmentProject>;
  projectDisplayNameByKey: ReadonlyMap<string, string>;
  onNavigate: (threadRef: ScopedThreadRef) => void;
}) {
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const [expanded, setExpanded] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const rows = props.threads
    .flatMap((thread) => {
      const message = thread.source.latestVisibleMessage;
      if (message === null) return [];
      const at = String(message.updatedAt);
      const atMs = Date.parse(at);
      if (Number.isNaN(atMs)) return [];
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      const lastVisitedAt = resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        localLastVisitedAtById[key],
      );
      const seenMs = lastVisitedAt ? Date.parse(lastVisitedAt) : Number.NaN;
      const unread =
        message.role !== "user" &&
        key !== props.routeThreadKey &&
        lastVisitedAt !== undefined &&
        (Number.isNaN(seenMs) || atMs > seenMs);
      return [{ key, thread, at, atMs, unread }];
    })
    .sort((left, right) => right.atMs - left.atMs);
  if (rows.length === 0) return null;
  const shown = showAll ? rows : rows.slice(0, COLLAPSED_ROW_COUNT);
  return (
    <>
      <li className="mx-0.5 list-none" data-testid="sidebar-recent-header">
        <CollapsibleSectionHeader
          expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          accessory={
            <span className="font-normal tabular-nums">
              {rows.filter((row) => row.unread).length || ""}
            </span>
          }
        >
          Recent
        </CollapsibleSectionHeader>
      </li>
      {expanded
        ? shown.map(({ key, thread, at, unread }) => {
            const projectKey = `${thread.environmentId}:${thread.projectId}`;
            const project = props.projectByKey.get(projectKey) ?? null;
            const active = key === props.routeThreadKey;
            return (
              <li key={key} className="list-none py-0.5">
                <button
                  type="button"
                  data-testid="sidebar-recent-row"
                  aria-current={active ? "page" : undefined}
                  aria-label={[
                    thread.title,
                    props.projectDisplayNameByKey.get(projectKey),
                    unread ? "new reply" : null,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                  className={cn(
                    "flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-(--sidebar-row-content-inset) py-1 text-left text-sm text-sidebar-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active && "bg-sidebar-row-active",
                  )}
                  onClick={() => props.onNavigate(scopeThreadRef(thread.environmentId, thread.id))}
                >
                  {project ? (
                    <ProjectFavicon project={project} className="size-4 shrink-0" />
                  ) : null}
                  <span className={cn("min-w-0 flex-1 truncate", unread && "font-medium")}>
                    {thread.title}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {formatRelativeTimeLabel(at)}
                  </span>
                  <span
                    aria-hidden
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      unread ? "bg-info" : "bg-transparent",
                    )}
                  />
                </button>
              </li>
            );
          })
        : null}
      {expanded && rows.length > COLLAPSED_ROW_COUNT ? (
        <li className="list-none">
          <button
            type="button"
            className="w-full cursor-pointer rounded-md px-(--sidebar-row-content-inset) py-1 text-left text-xs text-muted-foreground hover:bg-sidebar-row-hover"
            onClick={() => setShowAll((value) => !value)}
          >
            {showAll ? "Show less" : `Show ${rows.length - COLLAPSED_ROW_COUNT} more`}
          </button>
        </li>
      ) : null}
      <li aria-hidden className="mx-2.5 my-1.5 h-px list-none bg-sidebar-border/60" />
    </>
  );
});
