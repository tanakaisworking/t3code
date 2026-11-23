/* oxlint-disable t3code/no-untranslated-copy -- custom fork UI, kept untranslated */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { memo, type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";
import { useUiStateStore } from "../../uiStateStore";
import { hasUnseenCompletion, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";

const COLLAPSED_ROW_COUNT = 10;

/**
 * custom: Codex-style recent items. Unsettled threads ordered by their latest conversation (a sent
 * message or a run starting or finishing), so renames or pins do not reorder them. Rows are the
 * regular sidebar rows, so status, menus and clicks match the rest of the sidebar.
 */
export const SidebarRecentBlock = memo(function SidebarRecentBlock(props: {
  threads: ReadonlyArray<EnvironmentThreadShell>;
  routeThreadKey: string | null;
  renderRow: (thread: EnvironmentThreadShell) => ReactNode;
  className?: string | undefined;
}) {
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const [expanded, setExpanded] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const rows = props.threads
    .flatMap((thread) => {
      const atMs = Math.max(
        ...[
          thread.latestUserMessageAt,
          thread.latestRun?.startedAt ?? null,
          thread.latestRun?.completedAt ?? null,
        ]
          .map((value) => (value === null ? Number.NaN : Date.parse(value)))
          .filter((value) => !Number.isNaN(value)),
      );
      if (!Number.isFinite(atMs)) return [];
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      const lastVisitedAt = resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        localLastVisitedAtById[key],
      );
      const unread =
        key !== props.routeThreadKey && hasUnseenCompletion({ ...thread, lastVisitedAt });
      return [{ thread, atMs, unread }];
    })
    .sort((left, right) => right.atMs - left.atMs);
  if (rows.length === 0) return null;
  const shown = showAll ? rows : rows.slice(0, COLLAPSED_ROW_COUNT);
  return (
    <>
      <li className={cn("mx-0.5 list-none", props.className)} data-testid="sidebar-recent-header">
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
      {expanded ? shown.map(({ thread }) => props.renderRow(thread)) : null}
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
