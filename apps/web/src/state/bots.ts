import { useAtomValue } from "@effect/atom-react";
import {
  type BotInboxItem,
  type BotSummary,
  botInboxItems,
  botThreadKeys,
  createBotAtoms,
  type ScopedBot,
  summarizeBots,
} from "@t3tools/client-runtime/state/bots";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import { openBotDialog } from "../components/bots/BotDialog";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentThreadShells, threadFamilies } from "./threads";

export const botAtoms = createBotAtoms(connectionAtomRuntime);

const NO_BOTS: ReadonlyArray<ScopedBot> = [];
const NO_KEYS: ReadonlySet<string> = new Set();

/** Connected environments with bots turned on in Labs. */
const botsEnabledEnvironmentIdsAtom = (() => {
  let previous: ReadonlyArray<EnvironmentId> = [];
  return Atom.make((get) => {
    const next = [...get(environmentPresentations.serverConfigsAtom).keys()].filter(
      (environmentId) =>
        get(serverEnvironment.settingsValueAtom(environmentId))?.botsEnabled === true,
    );
    if (arrayElementsEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel("web-bots-enabled-environments"));
})();

const scopedBotsAtom = (() => {
  let previous: ReadonlyArray<ScopedBot> = NO_BOTS;
  return Atom.make((get): ReadonlyArray<ScopedBot> => {
    const next = get(botsEnabledEnvironmentIdsAtom).flatMap((environmentId) => {
      const data = AsyncResult.getOrElse(
        get(botAtoms.botsLive({ environmentId, input: {} })),
        () => null,
      );
      return (data?.bots ?? []).map((bot) => ({ environmentId, bot }));
    });
    const same =
      previous.length === next.length &&
      next.every(
        (scoped, index) =>
          scoped.bot === previous[index]?.bot &&
          scoped.environmentId === previous[index]?.environmentId,
      );
    if (same) return previous;
    previous = next.length === 0 ? NO_BOTS : next;
    return previous;
  }).pipe(Atom.withLabel("web-scoped-bots"));
})();

const botThreadKeysAtom = Atom.make((get) => {
  const bots = get(scopedBotsAtom);
  return bots.length === 0 ? NO_KEYS : botThreadKeys(bots);
}).pipe(Atom.withLabel("web-bot-thread-keys"));

type Summary = BotSummary<EnvironmentThreadShell>;
type InboxItem = BotInboxItem<EnvironmentThreadShell>;

const sameSummary = (left: Summary, right: Summary) =>
  left.bot === right.bot &&
  left.thread === right.thread &&
  (Object.keys(left.workers) as Array<keyof Summary["workers"]>).every((state) =>
    arrayElementsEqual(left.workers[state], right.workers[state]),
  );

// Shells change on every streamed event; keep the previous lists while their rows are the same,
// so the sidebar does not re-render for work outside the bots.
const botSummariesAtom = (() => {
  let previous: ReadonlyArray<Summary> = [];
  return Atom.make((get): ReadonlyArray<Summary> => {
    const bots = get(scopedBotsAtom);
    const next =
      bots.length === 0 ? [] : summarizeBots(bots, get(environmentThreadShells.threadShellsAtom));
    if (
      previous.length === next.length &&
      next.every((summary, index) => sameSummary(summary, previous[index]!))
    ) {
      return previous;
    }
    previous = next;
    return next;
  }).pipe(Atom.withLabel("web-bot-summaries"));
})();

const botInboxAtom = (() => {
  let previous: ReadonlyArray<InboxItem> = [];
  return Atom.make((get): ReadonlyArray<InboxItem> => {
    const next =
      get(botsEnabledEnvironmentIdsAtom).length === 0
        ? []
        : botInboxItems(get(environmentThreadShells.threadShellsAtom), get(botSummariesAtom));
    if (
      previous.length === next.length &&
      next.every(
        (item, index) =>
          item.thread === previous[index]?.thread &&
          item.kind === previous[index]?.kind &&
          item.bot?.bot === previous[index]?.bot?.bot,
      )
    ) {
      return previous;
    }
    previous = next;
    return next;
  }).pipe(Atom.withLabel("web-bot-inbox"));
})();

/** Keys of bot threads, which the sidebar lists as bot rows instead of thread rows. */
export function useBotThreadKeys(): ReadonlySet<string> {
  return useAtomValue(botThreadKeysAtom);
}

export function useBotSummaries(): ReadonlyArray<Summary> {
  return useAtomValue(botSummariesAtom);
}

export function useBotInbox(): ReadonlyArray<InboxItem> {
  return useAtomValue(botInboxAtom);
}

function readBotsEnabled(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(botsEnabledEnvironmentIdsAtom).includes(environmentId);
}

function readBotForThread(environmentId: EnvironmentId, threadId: string): ScopedBot | null {
  return (
    appAtomRegistry
      .get(scopedBotsAtom)
      .find(
        (scoped) => scoped.environmentId === environmentId && scoped.bot.threadId === threadId,
      ) ?? null
  );
}

/**
 * Keeps every bot's thread family loaded, so finished workers, which shells leave out, still
 * count and list under their bot.
 */
export function useBotThreadFamilies(bots: ReadonlyArray<ScopedBot>) {
  const key = bots.map(({ environmentId, bot }) => `${environmentId}\n${bot.threadId}`).join("\0");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts family reads in the shared atom registry and releases them on change or unmount
  useEffect(() => {
    if (key === "") return;
    const releases = key.split("\0").map((entry) => {
      const [environmentId, threadId] = entry.split("\n") as [EnvironmentId, string];
      return threadFamilies.mount(appAtomRegistry, environmentId, ThreadId.make(threadId));
    });
    return () => {
      for (const release of releases) release();
    };
  }, [key]);
}

/** Which bot entry a thread's action menu offers. */
export function botMenuAction(
  thread: Pick<
    EnvironmentThreadShell,
    "environmentId" | "id" | "lineage" | "delegatedFrom" | "archivedAt"
  >,
): "make" | "edit" | null {
  if (!readBotsEnabled(thread.environmentId)) return null;
  if (readBotForThread(thread.environmentId, thread.id) !== null) return "edit";
  return isListedThreadLineage(thread.lineage) &&
    thread.delegatedFrom == null &&
    thread.archivedAt === null
    ? "make"
    : null;
}

export function runBotMenuAction(
  action: "make-bot" | "edit-bot",
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id" | "title">,
) {
  const threadRef = { environmentId: thread.environmentId, threadId: thread.id };
  const existing = readBotForThread(thread.environmentId, thread.id);
  if (action === "edit-bot" && existing !== null) {
    openBotDialog({ mode: "edit", threadRef, bot: existing.bot });
    return;
  }
  openBotDialog({ mode: "create", threadRef, title: thread.title });
}
