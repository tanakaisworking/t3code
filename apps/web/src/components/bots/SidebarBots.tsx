import type { BotInboxItem, BotSummary } from "@t3tools/client-runtime/state/bots";
import { botWorkerState } from "@t3tools/client-runtime/state/bots";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuItem,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { BotIcon, EllipsisIcon, MessageCircleQuestionIcon, ShieldAlertIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { botAtoms, useBotInbox, useBotSummaries, useBotThreadFamilies } from "../../state/bots";
import { useProjects } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { useSidebar } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { openBotDialog } from "./BotDialog";

type Summary = BotSummary<EnvironmentThreadShell>;
type InboxItem = BotInboxItem<EnvironmentThreadShell>;

const COMPLETED_PAGE = 20;

type BotMenuId = "open" | "edit" | "pause" | "resume" | "unregister";

function useOpenThread() {
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  return (ref: ScopedThreadRef) => {
    // On a phone the sidebar is a sheet over the thread; close it as thread rows do.
    if (isMobile) setOpenMobile(false);
    void router.navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  };
}

/**
 * Bots (Labs): Needs you lists every pending approval and question across environments; each bot
 * is one row with its workers folded underneath. Renders nothing while no environment has bots on.
 */
export function SidebarBots(props: {
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly activeThreadKey: string | null;
}) {
  const summaries = useBotSummaries();
  const inbox = useBotInbox();
  useBotThreadFamilies(summaries);
  const visible =
    props.scopedProjectKeys === null
      ? summaries
      : summaries.filter((summary) =>
          props.scopedProjectKeys?.has(`${summary.environmentId}:${summary.bot.projectId}`),
        );
  if (inbox.length === 0 && visible.length === 0) return null;
  return (
    <div className="mx-0.5 mb-2 flex flex-col gap-px" data-testid="sidebar-bots">
      {inbox.length > 0 ? <NeedsYou items={inbox} /> : null}
      {visible.map((summary) => (
        <BotRow
          key={`${summary.environmentId}:${summary.bot.id}`}
          summary={summary}
          activeThreadKey={props.activeThreadKey}
        />
      ))}
    </div>
  );
}

function NeedsYou({ items }: { readonly items: ReadonlyArray<InboxItem> }) {
  const [expanded, setExpanded] = useState(true);
  const openThread = useOpenThread();
  const projects = useProjects();
  const gt = useGT();
  const projectTitle = (thread: EnvironmentThreadShell) =>
    projects.find(
      (project) =>
        project.environmentId === thread.environmentId && project.id === thread.projectId,
    )?.title ?? null;
  return (
    <div data-testid="sidebar-needs-you">
      <CollapsibleSectionHeader
        expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        tone="accent"
        accessory={<span className="font-normal tabular-nums">{items.length}</span>}
      >
        <T>Needs you</T>
      </CollapsibleSectionHeader>
      {expanded
        ? items.map((item) => {
            const Icon = item.kind === "approval" ? ShieldAlertIcon : MessageCircleQuestionIcon;
            const context = [projectTitle(item.thread), item.bot?.bot.name]
              .filter((part) => part != null)
              .join(" · ");
            return (
              <button
                key={`${item.thread.environmentId}:${item.thread.id}`}
                type="button"
                onClick={() =>
                  openThread({ environmentId: item.thread.environmentId, threadId: item.thread.id })
                }
                className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-sm text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
              >
                <Icon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{item.thread.title}</span>
                  <span className="truncate text-2xs text-sidebar-muted-foreground">
                    {item.kind === "approval" ? gt("Approval") : gt("Question")}
                    {context === "" ? "" : ` · ${context}`}
                  </span>
                </span>
              </button>
            );
          })
        : null}
    </div>
  );
}

function botStatusLabel(
  summary: Summary,
  gt: ReturnType<typeof useGT>,
): { label: string; tone: "attention" | "muted" } | null {
  const needsYou =
    summary.workers.needs_you.length +
    (summary.thread && botWorkerState(summary.thread) === "needs_you" ? 1 : 0);
  if (needsYou > 0)
    return { label: gt("Needs you {count}", { count: needsYou }), tone: "attention" };
  if (summary.bot.status === "paused") return { label: gt("Paused"), tone: "muted" };
  const working =
    summary.workers.running.length > 0 ||
    (summary.thread !== null && botWorkerState(summary.thread) === "running");
  return working ? { label: gt("Working"), tone: "muted" } : null;
}

function BotRow({
  summary,
  activeThreadKey,
}: {
  readonly summary: Summary;
  readonly activeThreadKey: string | null;
}) {
  const { bot, environmentId, workers } = summary;
  const [workersExpanded, setWorkersExpanded] = useState(false);
  const [completedExpanded, setCompletedExpanded] = useState(false);
  const [completedShown, setCompletedShown] = useState(COMPLETED_PAGE);
  const openThread = useOpenThread();
  const gt = useGT();
  const setStatus = useAtomCommand(botAtoms.setBotStatus, { label: "bot status" });
  const deleteBot = useAtomCommand(botAtoms.deleteBot, { label: "bot unregister" });
  const botRef = { environmentId, threadId: bot.threadId };
  // A worker's route resolves to its bot's thread, so the bot row stays marked while one is open.
  const isActive = activeThreadKey === scopedThreadKey(scopeThreadRef(environmentId, bot.threadId));
  const status = botStatusLabel(summary, gt);
  const live = [...workers.needs_you, ...workers.running, ...workers.failed, ...workers.stopped];
  const liveCount = workers.needs_you.length + workers.running.length;

  const report = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: error instanceof Error ? error.message : String(error),
      }),
    );
  };

  const openMenu = async (position: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api) return;
    const canOperate = readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
    const items: ReadonlyArray<ContextMenuItem<BotMenuId>> = [
      { id: "open", label: gt("Open bot thread"), icon: "message-square" },
      { id: "edit", label: gt("Edit bot…"), icon: "pencil", disabled: !canOperate },
      bot.status === "paused"
        ? { id: "resume", label: gt("Resume bot"), icon: "clock", disabled: !canOperate }
        : { id: "pause", label: gt("Pause bot"), icon: "clock", disabled: !canOperate },
      {
        id: "unregister",
        label: gt("Unregister bot"),
        icon: "trash",
        destructive: true,
        separatorBefore: true,
        disabled: !canOperate,
      },
    ];
    const clicked = await api.contextMenu.show(items, position);
    switch (clicked) {
      case "open":
        openThread(botRef);
        return;
      case "edit":
        openBotDialog({ mode: "edit", threadRef: botRef, bot });
        return;
      case "resume":
        report(
          gt("Could not resume the bot"),
          await setStatus({ environmentId, input: { id: bot.id, status: "active" } }),
        );
        return;
      case "pause": {
        const confirmed = await api.dialogs.confirm(
          gt(
            'Pause bot "{name}"?\nThis stops its current turn and every running worker. It starts no workers until you resume it.',
            { name: bot.name },
          ),
        );
        if (!confirmed) return;
        report(
          gt("Could not pause the bot"),
          await setStatus({ environmentId, input: { id: bot.id, status: "paused" } }),
        );
        return;
      }
      case "unregister": {
        const confirmed = await api.dialogs.confirm(
          gt('Unregister bot "{name}"?\nIts thread and workers stay as ordinary threads.', {
            name: bot.name,
          }),
        );
        if (!confirmed) return;
        report(
          gt("Could not unregister the bot"),
          await deleteBot({ environmentId, input: { id: bot.id } }),
        );
        return;
      }
      default:
        return;
    }
  };

  return (
    <div data-testid="sidebar-bot-row" className="flex flex-col">
      <div
        className={cn(
          "group flex h-8 items-center gap-1 rounded-md ps-2 pe-1",
          isActive ? "bg-sidebar-row-active" : "hover:bg-sidebar-row-hover",
        )}
        onContextMenu={(event) => {
          event.preventDefault();
          void openMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        <button
          type="button"
          onClick={() => openThread(botRef)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-sm text-sidebar-foreground focus-visible:outline-none"
        >
          <BotIcon aria-hidden className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
          <span className="truncate font-medium">{bot.name}</span>
        </button>
        {status === null ? null : (
          <span
            className={cn(
              "shrink-0 text-2xs tabular-nums",
              status.tone === "attention"
                ? "text-warning-foreground"
                : "text-sidebar-muted-foreground",
            )}
          >
            {status.label}
          </span>
        )}
        <Button
          size="icon-micro"
          variant="ghost-muted"
          aria-label={gt("Actions for {name}", { name: bot.name })}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            void openMenu({ x: rect.left, y: rect.bottom });
          }}
        >
          <EllipsisIcon />
        </Button>
      </div>
      <div className="ms-3 flex flex-col border-s border-sidebar-border/60 ps-1">
        <CollapsibleSectionHeader
          expanded={workersExpanded}
          onClick={() => setWorkersExpanded((value) => !value)}
          data-testid="sidebar-bot-workers-toggle"
        >
          {workers.failed.length === 0 && workers.stopped.length === 0
            ? gt("Workers ({running} running)", { running: liveCount })
            : gt("Workers ({running} running, {failed} failed, {stopped} stopped)", {
                running: liveCount,
                failed: workers.failed.length,
                stopped: workers.stopped.length,
              })}
        </CollapsibleSectionHeader>
        {workersExpanded ? <WorkerRows threads={live} onOpen={openThread} /> : null}
        <CollapsibleSectionHeader
          expanded={completedExpanded}
          onClick={() => setCompletedExpanded((value) => !value)}
          data-testid="sidebar-bot-completed-toggle"
        >
          {gt("Completed ({count})", { count: workers.completed.length })}
        </CollapsibleSectionHeader>
        {completedExpanded ? (
          <>
            <WorkerRows threads={workers.completed.slice(0, completedShown)} onOpen={openThread} />
            {workers.completed.length > completedShown ? (
              <button
                type="button"
                onClick={() => setCompletedShown((count) => count + COMPLETED_PAGE)}
                className="h-7 cursor-pointer rounded-md px-2 text-left text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
              >
                <T>Show more</T>
              </button>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

const STATE_DOT = {
  needs_you: "bg-warning",
  running: "bg-info",
  failed: "bg-destructive",
  stopped: "bg-muted-foreground",
  completed: "bg-success",
} as const;

function WorkerRows({
  threads,
  onOpen,
}: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  if (threads.length === 0) {
    return (
      <span className="px-2 py-1 text-xs text-sidebar-muted-foreground/75">
        <T>None</T>
      </span>
    );
  }
  return threads.map((thread) => (
    <button
      key={`${thread.environmentId}:${thread.id}`}
      type="button"
      data-testid="sidebar-bot-worker-row"
      onClick={() => onOpen({ environmentId: thread.environmentId, threadId: thread.id })}
      className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
    >
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", STATE_DOT[botWorkerState(thread)])}
      />
      <span className="truncate">{thread.title}</span>
    </button>
  ));
}
