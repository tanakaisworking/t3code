import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  Bot,
  BotError,
  botOwnerCandidate,
  DEFAULT_BOT_MAX_CONCURRENT_WORKERS,
  type BotCreateInput,
  type BotDeleteInput,
  type BotDeleteResult,
  type BotId,
  type BotListResult,
  type BotMutationResult,
  type BotSetStatusInput,
  type BotUpdateInput,
} from "@t3tools/contracts/bots";
import {
  isListedThreadLineage,
  isLiveSubagentShell,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  BotDelegationGuard,
  BotDelegationRefused,
  type BotDelegationGuardShape,
} from "./BotDelegationGuard.ts";

export interface BotServiceShape {
  readonly subscribe: () => Stream.Stream<BotListResult, BotError>;
  readonly list: Effect.Effect<ReadonlyArray<Bot>, BotError>;
  readonly create: (input: BotCreateInput) => Effect.Effect<BotMutationResult, BotError>;
  readonly update: (input: BotUpdateInput) => Effect.Effect<BotMutationResult, BotError>;
  readonly setStatus: (input: BotSetStatusInput) => Effect.Effect<BotMutationResult, BotError>;
  /** Unregisters the bot. Its thread and workers stay as ordinary threads. */
  readonly remove: (input: BotDeleteInput) => Effect.Effect<BotDeleteResult, BotError>;
}

export class BotService extends Context.Service<BotService, BotServiceShape>()(
  "t3/bots/BotService",
) {}

const BotRow = Schema.Struct({
  /** The version whose instructions the bot's thread has not been sent yet; null once sent. */
  pendingSince: Schema.NullOr(Schema.String),
  id: Bot.fields.id,
  projectId: Bot.fields.projectId,
  threadId: Bot.fields.threadId,
  name: Bot.fields.name,
  role: Bot.fields.role,
  instructions: Bot.fields.instructions,
  status: Bot.fields.status,
  maxConcurrentWorkers: Bot.fields.maxConcurrentWorkers,
  createdAt: Bot.fields.createdAt,
  updatedAt: Bot.fields.updatedAt,
});

const LIVE_TASK_STATUSES = new Set(["pending", "running", "waiting"]);

const botError = (message: string, botId?: BotId, cause?: unknown) =>
  new BotError({
    message,
    ...(botId === undefined ? {} : { botId }),
    ...(cause === undefined ? {} : { cause }),
  });

/** What a bot's thread is told when its instructions are set or changed. */
function botInstructionsMessage(bot: Bot): string {
  const role = bot.role.trim() === "" ? "" : ` Your role: ${bot.role.trim()}.`;
  return [
    `You are "${bot.name}", a persistent coordinator bot for this project.${role}`,
    `Delegate work with the T3 Code \`delegate_task\` tool, check on it with \`task_status\`, and stop it with \`task_cancel\`. Workers report back to you; summarize their results for the user. You have a limit on workers running at once; a refused delegation says how many run, so wait for one to finish. While you are paused, delegations are refused.`,
    "When you need a human decision, ask with your question tool and include why it is needed, the options, your recommendation and its reason, the impact, and related artifacts such as pull requests or files. It reaches the user's Inbox.",
    ...(bot.instructions.trim() === "" ? [] : ["", "## Instructions", "", bot.instructions.trim()]),
  ].join("\n");
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const changes = yield* PubSub.sliding<void>(1);
  const mutationLock = yield* Semaphore.make(1);
  const delegationLocks = new Map<BotId, Semaphore.Semaphore>();

  // Kept out of the numbered migrations so this fork's table never takes an id upstream assigns.
  yield* sql`
    CREATE TABLE IF NOT EXISTS bots (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      thread_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      instructions TEXT NOT NULL,
      status TEXT NOT NULL,
      max_concurrent_workers INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      instructions_pending_since TEXT
    )
  `.pipe(Effect.orDie);

  const selectRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: BotRow,
    execute: () => sql`
      SELECT id, project_id AS "projectId", thread_id AS "threadId", name, role, instructions,
        status, max_concurrent_workers AS "maxConcurrentWorkers", created_at AS "createdAt",
        updated_at AS "updatedAt", instructions_pending_since AS "pendingSince"
      FROM bots ORDER BY created_at, id
    `,
  });

  // This service is the table's only writer, so reads come from memory: delegation checks stay
  // off the database.
  const rows = yield* selectRows(undefined).pipe(Effect.orDie);
  const cache = yield* Ref.make<ReadonlyArray<Bot>>(
    rows.map(({ pendingSince: _pendingSince, ...bot }) => bot),
  );
  const pending = new Map<BotId, string>(
    rows.flatMap((row) => (row.pendingSince === null ? [] : [[row.id, row.pendingSince] as const])),
  );
  const list: BotServiceShape["list"] = Ref.get(cache);
  const cachedBots = Ref.get(cache);

  /** Saves the bot and whether its instructions still need sending, in one statement. */
  const write = Effect.fn("BotService.write")(function* (
    bot: Bot,
    pendingSince: string | null = pending.get(bot.id) ?? null,
  ) {
    yield* sql`
      INSERT INTO bots (id, project_id, thread_id, name, role, instructions, status,
        max_concurrent_workers, created_at, updated_at, instructions_pending_since)
      VALUES (${bot.id}, ${bot.projectId}, ${bot.threadId}, ${bot.name}, ${bot.role},
        ${bot.instructions}, ${bot.status}, ${bot.maxConcurrentWorkers}, ${bot.createdAt},
        ${bot.updatedAt}, ${pendingSince})
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, role = excluded.role,
        instructions = excluded.instructions, status = excluded.status,
        max_concurrent_workers = excluded.max_concurrent_workers, updated_at = excluded.updated_at,
        instructions_pending_since = excluded.instructions_pending_since
    `.pipe(Effect.mapError((cause) => botError("Could not save the bot.", bot.id, cause)));
    if (pendingSince === null) pending.delete(bot.id);
    else pending.set(bot.id, pendingSince);
    yield* Ref.update(cache, (bots) =>
      bots.some((candidate) => candidate.id === bot.id)
        ? bots.map((candidate) => (candidate.id === bot.id ? bot : candidate))
        : [...bots, bot],
    );
    yield* PubSub.publish(changes, undefined);
  });

  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const requireEnabled = serverSettings.getSettings.pipe(
    Effect.mapError((cause) => botError("Could not read settings.", undefined, cause)),
    Effect.flatMap((settings) =>
      settings.botsEnabled
        ? Effect.void
        : Effect.fail(botError("Bots are off. Turn them on in Settings > Labs.")),
    ),
  );

  const requireBot = Effect.fn("BotService.requireBot")(function* (id: BotId) {
    const bot = (yield* list).find((candidate) => candidate.id === id);
    if (bot === undefined) return yield* botError("That bot no longer exists.", id);
    return bot;
  });

  const clearPending = Effect.fn("BotService.clearPending")(function* (botId: BotId) {
    yield* sql`UPDATE bots SET instructions_pending_since = NULL WHERE id = ${botId}`.pipe(
      Effect.mapError((cause) => botError("Could not save the bot.", botId, cause)),
    );
    pending.delete(botId);
  });

  /**
   * Sends the bot's pending instructions, unless it is paused: a paused bot gets them when it
   * resumes. A failed send stays pending, so the next save or resume sends it again. Callers hold
   * the mutation lock, so the text and the pending version are the latest saved.
   */
  const deliverInstructions = Effect.fn("BotService.deliverInstructions")(function* (bot: Bot) {
    const since = pending.get(bot.id);
    if (since === undefined || bot.status === "paused") return;
    // One command per pending version, so a send that landed before its failure was reported replays.
    const key = `bot:${bot.id}:instructions:${since}`;
    yield* threadManagement
      .sendToThread({
        projectId: bot.projectId,
        commandId: CommandId.make(key),
        threadId: bot.threadId,
        messageId: MessageId.make(key),
        text: botInstructionsMessage(bot),
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError((cause) =>
          botError(
            "Saved the bot, but could not send its instructions to its thread.",
            bot.id,
            cause,
          ),
        ),
      );
    yield* clearPending(bot.id);
  });

  const create: BotServiceShape["create"] = Effect.fn("BotService.create")(function* (input) {
    yield* requireEnabled;
    const created = yield* mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const bots = yield* list;
        const existing = bots.find((bot) => bot.id === input.id);
        if (existing !== undefined) {
          if (existing.threadId !== input.threadId) {
            return yield* botError("That bot id belongs to another thread.", input.id);
          }
          return { bot: existing };
        }
        if (bots.some((bot) => bot.threadId === input.threadId)) {
          return yield* botError("This thread is already a bot.", input.id);
        }
        const thread = yield* threadManagement
          .getThreadShell(input.threadId)
          .pipe(
            Effect.mapError((cause) => botError("Could not read the thread.", input.id, cause)),
          );
        if (thread === null || thread.deletedAt !== null) {
          return yield* botError("That thread no longer exists.", input.id);
        }
        if (thread.archivedAt !== null) {
          return yield* botError("Unarchive the thread before making it a bot.", input.id);
        }
        if (!isListedThreadLineage(thread.lineage) || thread.delegatedFrom != null) {
          return yield* botError("A subagent or delegated task cannot be a bot.", input.id);
        }
        const now = yield* nowIso;
        const bot: Bot = {
          id: input.id,
          projectId: thread.projectId,
          threadId: thread.id,
          name: input.name,
          role: input.role ?? "",
          instructions: input.instructions ?? "",
          status: "active",
          maxConcurrentWorkers: input.maxConcurrentWorkers ?? DEFAULT_BOT_MAX_CONCURRENT_WORKERS,
          createdAt: now,
          updatedAt: now,
        };
        yield* write(bot, now);
        return { bot };
      }),
    );
    yield* mutationLock.withPermits(1)(
      Effect.flatMap(requireBot(created.bot.id), deliverInstructions),
    );
    return { bot: created.bot };
  });

  const update: BotServiceShape["update"] = Effect.fn("BotService.update")(function* (input) {
    yield* requireEnabled;
    const bot = yield* mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* requireBot(input.id);
        const next: Bot = {
          ...current,
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.role === undefined ? {} : { role: input.role }),
          ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
          ...(input.maxConcurrentWorkers === undefined
            ? {}
            : { maxConcurrentWorkers: input.maxConcurrentWorkers }),
          updatedAt: yield* nowIso,
        };
        const instructionsChanged =
          next.instructions !== current.instructions || next.role !== current.role;
        yield* instructionsChanged ? write(next, next.updatedAt) : write(next);
        yield* deliverInstructions(next);
        return next;
      }),
    );
    return { bot };
  });

  // Holds the bot's delegation lock, so no delegation checked before a pause dispatches after its stop.
  const setStatus: BotServiceShape["setStatus"] = (input) =>
    lockFor(input.id).withPermits(1)(setStatusLocked(input));

  const setStatusLocked = Effect.fn("BotService.setStatus")(function* (input: BotSetStatusInput) {
    const bot = yield* mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* requireBot(input.id);
        if (current.status === input.status) return current;
        // Resuming works with bots off, so turning them off never strands a paused one.
        if (input.status === "active") {
          const next: Bot = { ...current, status: "active", updatedAt: yield* nowIso };
          yield* write(next);
          return next;
        }
        yield* requireEnabled;
        const next: Bot = { ...current, status: "paused", updatedAt: yield* nowIso };
        yield* write(next);
        return next;
      }),
    );
    if (input.status === "active") {
      yield* mutationLock.withPermits(1)(Effect.flatMap(requireBot(bot.id), deliverInstructions));
    }
    if (input.status === "paused") {
      // Stop the bot's run and every worker under it. Delegations stay refused while paused.
      yield* threadManagement
        .dispatch({
          type: "thread.stop",
          commandId: CommandId.make(`bot:${bot.id}:pause:${bot.updatedAt}`),
          threadId: bot.threadId,
          reason: "The bot was paused.",
        })
        .pipe(
          Effect.mapError((cause) =>
            botError("Paused the bot, but could not stop its work.", bot.id, cause),
          ),
        );
    }
    return { bot };
  });

  const remove: BotServiceShape["remove"] = Effect.fn("BotService.remove")(function* (input) {
    yield* mutationLock.withPermits(1)(
      sql`DELETE FROM bots WHERE id = ${input.id}`.pipe(
        Effect.mapError((cause) => botError("Could not unregister the bot.", input.id, cause)),
        Effect.andThen(
          Ref.update(cache, (bots) => bots.filter((candidate) => candidate.id !== input.id)),
        ),
      ),
    );
    delegationLocks.delete(input.id);
    yield* PubSub.publish(changes, undefined);
    return { id: input.id };
  });

  const subscribe: BotServiceShape["subscribe"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change between the two is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        const read = list.pipe(Effect.map((bots) => ({ bots })));
        return Stream.concat(
          Stream.fromEffect(read),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => read)),
        );
      }),
    );

  const shellOf = (threadId: ThreadId) =>
    threadManagement
      .getThreadShell(threadId)
      .pipe(
        Effect.map((shell) => (shell === null || shell.deletedAt !== null ? undefined : shell)),
      );

  /** The local bot whose worker `threadId` is, or which owns that thread. */
  const owningBot = Effect.fn("BotService.owningBot")(function* (
    threadId: ThreadId,
    bots: ReadonlyArray<Bot>,
  ) {
    const byThread = new Map(bots.map((bot) => [bot.threadId, bot] as const));
    const direct = byThread.get(threadId);
    if (direct !== undefined) return direct;
    const chain = new Map<ThreadId, OrchestrationV2ThreadShell>();
    let current = yield* shellOf(threadId);
    const start = current;
    while (current !== undefined && !chain.has(current.id) && chain.size < 64) {
      chain.set(current.id, current);
      const parentId = current.lineage.parentThreadId;
      if (isListedThreadLineage(current.lineage) || parentId === null) break;
      current = yield* shellOf(parentId);
    }
    if (start === undefined) return undefined;
    const owner = botOwnerCandidate(start, (id) => chain.get(id));
    return owner === null || owner.environmentId !== null
      ? undefined
      : byThread.get(owner.threadId);
  });

  const liveWorkerCount = Effect.fn("BotService.liveWorkerCount")(function* (bot: Bot) {
    const read = yield* threadManagement.readShellSnapshot({
      location: "active",
      familyOf: bot.threadId,
    });
    const { threads } = yield* read;
    const byId = new Map(threads.map((thread) => [thread.id, thread] as const));
    const liveWorkers = threads.filter((thread) => {
      if (thread.id === bot.threadId || !isLiveSubagentShell(thread)) return false;
      const owner = botOwnerCandidate(thread, (id) => byId.get(id));
      return owner !== null && owner.environmentId === null && owner.threadId === bot.threadId;
    });
    // Tasks running in a linked environment have no thread here; the task records of the bot and
    // its live workers hold them.
    let remote = 0;
    for (const threadId of [bot.threadId, ...liveWorkers.map((thread) => thread.id)]) {
      const { subagents } = yield* threadManagement.getThreadRecords(threadId, ["subagents"]);
      remote += subagents.filter(
        (task) =>
          task.origin === "app_owned" &&
          task.remoteChild !== undefined &&
          LIVE_TASK_STATUSES.has(task.status),
      ).length;
    }
    return liveWorkers.length + remote;
  });

  const lockFor = (botId: BotId) => {
    const existing = delegationLocks.get(botId);
    if (existing !== undefined) return existing;
    const created = Semaphore.makeUnsafe(1);
    delegationLocks.set(botId, created);
    return created;
  };

  /** The bot `callerThreadId` works for, while bots are on. */
  const guardedBot = Effect.fn("BotService.guardedBot")(function* (callerThreadId: ThreadId) {
    const settings = yield* serverSettings.getSettings.pipe(Effect.option);
    if (settings._tag === "None" || !settings.value.botsEnabled) return undefined;
    const bots = yield* cachedBots;
    if (bots.length === 0) return undefined;
    // Not knowing whose worker the caller is must not let it past a paused bot or its limit.
    return yield* owningBot(callerThreadId, bots).pipe(
      Effect.mapError(
        (cause) =>
          new BotDelegationRefused({
            message: "Could not tell which bot this thread works for, so no worker was started.",
            cause,
          }),
      ),
    );
  });

  const assertCanDelegate = Effect.fn("BotService.assertCanDelegate")(function* (botId: BotId) {
    // Re-read under the lock: a pause or an edit may have landed since the first read.
    const latest = (yield* cachedBots).find((candidate) => candidate.id === botId);
    if (latest === undefined) return;
    if (latest.status === "paused") {
      return yield* new BotDelegationRefused({
        message: `Bot "${latest.name}" is paused, so it cannot start workers. Ask the user to resume it.`,
      });
    }
    const live = yield* liveWorkerCount(latest).pipe(
      Effect.mapError(
        (cause) =>
          new BotDelegationRefused({
            message: "Could not count this bot's running workers, so no worker was started.",
            cause,
          }),
      ),
    );
    if (live >= latest.maxConcurrentWorkers) {
      return yield* new BotDelegationRefused({
        message: `Bot "${latest.name}" already runs ${live} of its ${latest.maxConcurrentWorkers} workers. Wait for one to finish, then delegate again.`,
      });
    }
  });

  const guard: BotDelegationGuardShape["guard"] = (callerThreadId, dispatch) =>
    guardedBot(callerThreadId).pipe(
      Effect.flatMap((bot) =>
        bot === undefined
          ? dispatch
          : lockFor(bot.id).withPermits(1)(
              assertCanDelegate(bot.id).pipe(Effect.andThen(dispatch)),
            ),
      ),
    );

  return {
    service: BotService.of({ subscribe, list, create, update, setStatus, remove }),
    guard: { guard },
  };
});

/** Provides the service and the delegation guard `delegate_task` consults. */
export const layer = Layer.effectContext(
  make.pipe(
    Effect.map(({ service, guard }) =>
      Context.make(BotService, service).pipe(Context.add(BotDelegationGuard, guard)),
    ),
  ),
);
