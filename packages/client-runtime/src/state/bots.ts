import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type Bot, botOwnerCandidate } from "@t3tools/contracts/bots";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** Bots (Labs) on each environment, and the commands that change them. */
export function createBotAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
) {
  return {
    botsLive: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:bots:live",
      tag: WS_METHODS.botsSubscribe,
    }),
    createBot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:create",
      tag: WS_METHODS.botsCreate,
    }),
    updateBot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:update",
      tag: WS_METHODS.botsUpdate,
    }),
    setBotStatus: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:set-status",
      tag: WS_METHODS.botsSetStatus,
    }),
    deleteBot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:bots:delete",
      tag: WS_METHODS.botsDelete,
    }),
  };
}

export interface ScopedBot {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
}

export type BotWorkerState = "needs_you" | "running" | "failed" | "stopped" | "completed";

type WorkerThread = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "lineage"
  | "delegatedFrom"
  | "archivedAt"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "latestRun"
  | "runtime"
>;

const keyOf = (thread: Pick<WorkerThread, "environmentId" | "id">) =>
  threadKey({ environmentId: thread.environmentId, threadId: thread.id });

const LIVE_RUN_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export function botWorkerState(thread: WorkerThread): BotWorkerState {
  if (thread.hasPendingApprovals || thread.hasPendingUserInput) return "needs_you";
  const runStatus = thread.latestRun?.status;
  if (
    (runStatus !== undefined && LIVE_RUN_STATUSES.has(runStatus)) ||
    (thread.runtime?.activeRunId ?? null) !== null
  ) {
    return "running";
  }
  if (runStatus === "failed") return "failed";
  return runStatus === "interrupted" || runStatus === "cancelled" || runStatus === "rolled_back"
    ? "stopped"
    : "completed";
}

export interface BotSummary<T extends WorkerThread> {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  /** The bot's own thread, while the client has it. */
  readonly thread: T | null;
  /** Newest first within each state. */
  readonly workers: Readonly<Record<BotWorkerState, ReadonlyArray<T>>>;
}

const sortKey = (thread: WorkerThread) =>
  thread.latestRun?.completedAt ?? thread.latestRun?.requestedAt ?? "";

/**
 * Each bot with its workers, grouped by state. A worker is a thread whose subagent chain ends at
 * the bot's thread, or a task a linked environment runs for it. Archived workers are left out;
 * they stay in the archive.
 */
export function summarizeBots<T extends WorkerThread>(
  bots: ReadonlyArray<ScopedBot>,
  threads: ReadonlyArray<T>,
): ReadonlyArray<BotSummary<T>> {
  const byKey = new Map(threads.map((thread) => [keyOf(thread), thread] as const));
  const workersByBot = new Map<string, Record<BotWorkerState, T[]>>();
  const botKeys = new Set(
    bots.map(({ environmentId, bot }) => threadKey({ environmentId, threadId: bot.threadId })),
  );
  const seen = new Set<string>();
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    // A thread can reach the client twice, from the shell and a family read; count it once.
    if (seen.has(keyOf(thread))) continue;
    seen.add(keyOf(thread));
    const owner = botOwnerCandidate(thread, (threadId: ThreadId) =>
      byKey.get(threadKey({ environmentId: thread.environmentId, threadId })),
    );
    if (owner === null) continue;
    const key = threadKey({
      environmentId: owner.environmentId ?? thread.environmentId,
      threadId: owner.threadId,
    });
    if (!botKeys.has(key)) continue;
    const groups = workersByBot.get(key) ?? {
      needs_you: [],
      running: [],
      failed: [],
      stopped: [],
      completed: [],
    };
    groups[botWorkerState(thread)].push(thread);
    workersByBot.set(key, groups);
  }
  return bots.map(({ environmentId, bot }) => {
    const key = threadKey({ environmentId, threadId: bot.threadId });
    const groups = workersByBot.get(key);
    const sorted = (list: T[] | undefined) =>
      [...(list ?? [])].sort((left, right) => sortKey(right).localeCompare(sortKey(left)));
    return {
      environmentId,
      bot,
      thread: byKey.get(key) ?? null,
      workers: {
        needs_you: sorted(groups?.needs_you),
        running: sorted(groups?.running),
        failed: sorted(groups?.failed),
        stopped: sorted(groups?.stopped),
        completed: sorted(groups?.completed),
      },
    };
  });
}

/** Keys of bot threads, which the sidebar shows as bot rows instead of thread rows. */
export function botThreadKeys(bots: ReadonlyArray<ScopedBot>): ReadonlySet<string> {
  return new Set(
    bots.map(({ environmentId, bot }) => threadKey({ environmentId, threadId: bot.threadId })),
  );
}

/** `threads` without bot threads; the same array while there are none. */
export function withoutBotThreads<T extends Pick<WorkerThread, "environmentId" | "id">>(
  threads: ReadonlyArray<T>,
  botKeys: ReadonlySet<string>,
): ReadonlyArray<T> {
  return botKeys.size === 0 ? threads : threads.filter((thread) => !botKeys.has(keyOf(thread)));
}

type InboxThread = WorkerThread &
  Pick<EnvironmentThreadShell, "projectId" | "title" | "updatedAt" | "pendingUserInputAt">;

export interface BotInboxItem<T extends InboxThread> {
  readonly thread: T;
  readonly kind: "approval" | "input";
  /** The bot the thread works for, or is. */
  readonly bot: ScopedBot | null;
}

/**
 * Every thread, in every environment, holding an approval or a question for the user, oldest
 * first so nothing waits behind newer work. Each request is listed on the thread that holds it.
 */
export function botInboxItems<T extends InboxThread>(
  threads: ReadonlyArray<T>,
  summaries: ReadonlyArray<BotSummary<T>>,
): ReadonlyArray<BotInboxItem<T>> {
  const botByThread = new Map<string, ScopedBot>();
  for (const summary of summaries) {
    const scoped = { environmentId: summary.environmentId, bot: summary.bot };
    botByThread.set(
      threadKey({ environmentId: summary.environmentId, threadId: summary.bot.threadId }),
      scoped,
    );
    for (const thread of summary.workers.needs_you) botByThread.set(keyOf(thread), scoped);
  }
  return threads
    .filter(
      (thread) =>
        thread.archivedAt === null && (thread.hasPendingApprovals || thread.hasPendingUserInput),
    )
    .map((thread) => ({
      thread,
      kind: thread.hasPendingApprovals ? ("approval" as const) : ("input" as const),
      bot: botByThread.get(keyOf(thread)) ?? null,
    }))
    .sort((left, right) =>
      (left.thread.pendingUserInputAt ?? left.thread.updatedAt).localeCompare(
        right.thread.pendingUserInputAt ?? right.thread.updatedAt,
      ),
    );
}
