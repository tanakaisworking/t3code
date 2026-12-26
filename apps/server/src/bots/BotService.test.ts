// oxlint-disable t3code/no-mock-soup-in-tests -- Fork-only suite older than the rule; its settings and thread-shell stand-ins have no Story equivalent.
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BotId } from "@t3tools/contracts/bots";
import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { BotDelegationGuard } from "./BotDelegationGuard.ts";
import * as BotService from "./BotService.ts";

const projectId = ProjectId.make("project:bots");
const botThreadId = ThreadId.make("thread:bot");

type ShellInput = {
  readonly id: string;
  readonly parent?: string;
  readonly relationship?: "fork" | "subagent";
  readonly root?: string;
  readonly status?: OrchestrationV2ThreadShell["status"];
  readonly sideChat?: boolean;
  readonly archived?: boolean;
  readonly delegatedFrom?: { readonly environmentId: string; readonly threadId: string };
};

const shell = (input: ShellInput) =>
  ({
    id: ThreadId.make(input.id),
    projectId,
    lineage: {
      parentThreadId: input.parent === undefined ? null : ThreadId.make(input.parent),
      relationshipToParent: input.relationship ?? null,
      rootThreadId: ThreadId.make(input.root ?? input.parent ?? input.id),
      ...(input.sideChat === true ? { sideChat: true } : {}),
    },
    // Threads launched over MCP store `delegatedFrom: null`, so ordinary threads carry it.
    delegatedFrom: input.delegatedFrom ?? null,
    status: input.status ?? "idle",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    archivedAt: input.archived === true ? "2026-11-01T00:00:00.000Z" : null,
    deletedAt: null,
  }) as unknown as OrchestrationV2ThreadShell;

interface Harness {
  readonly threads: Ref.Ref<ReadonlyArray<OrchestrationV2ThreadShell>>;
  readonly dispatched: Ref.Ref<ReadonlyArray<OrchestrationV2ServerCommand>>;
  readonly sent: Ref.Ref<ReadonlyArray<{ readonly commandId: string; readonly text: string }>>;
  readonly remoteTasks: Ref.Ref<ReadonlyArray<string>>;
  readonly failNextSend: Ref.Ref<boolean>;
  readonly botsEnabled: Ref.Ref<boolean>;
}

const makeHarness = Effect.gen(function* () {
  return {
    threads: yield* Ref.make<ReadonlyArray<OrchestrationV2ThreadShell>>([
      shell({ id: botThreadId }),
    ]),
    dispatched: yield* Ref.make<ReadonlyArray<OrchestrationV2ServerCommand>>([]),
    sent: yield* Ref.make<ReadonlyArray<{ readonly commandId: string; readonly text: string }>>([]),
    remoteTasks: yield* Ref.make<ReadonlyArray<string>>([]),
    failNextSend: yield* Ref.make(false),
    botsEnabled: yield* Ref.make(true),
  } satisfies Harness;
});

const dependencies = (harness: Harness) =>
  Layer.mergeAll(
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: (threadId) =>
        Ref.get(harness.threads).pipe(
          Effect.map((threads) => threads.find((thread) => thread.id === threadId) ?? null),
        ),
      readShellSnapshot: () =>
        Effect.succeed(
          Ref.get(harness.threads).pipe(Effect.map((threads) => ({ threads }) as never)),
        ),
      sendToThread: (input) =>
        Ref.getAndSet(harness.failNextSend, false).pipe(
          Effect.flatMap((fail) =>
            fail
              ? Effect.fail(new Error("send failed") as never)
              : Ref.update(harness.sent, (sent) => [
                  ...sent,
                  { commandId: input.commandId, text: input.text },
                ]),
          ),
          Effect.as({} as never),
        ),
      getThreadRecords: () =>
        Ref.get(harness.remoteTasks).pipe(
          Effect.map(
            (statuses) =>
              ({
                subagents: statuses.map((status) => ({
                  origin: "app_owned",
                  remoteChild: { environmentId: "env:linked", threadId: "thread:remote" },
                  status,
                })),
              }) as never,
          ),
        ),
      dispatch: (command) =>
        Ref.update(harness.dispatched, (commands) => [...commands, command]).pipe(
          Effect.as({ storedEvents: [] } as never),
        ),
    }),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Ref.get(harness.botsEnabled).pipe(
        Effect.map((botsEnabled) => ({ ...DEFAULT_SERVER_SETTINGS, botsEnabled })),
      ),
    }),
  );

/** One database across server instances, so a rebuilt layer is a restart. */
const sqlLayer = NodeSqliteClient.layer({ filename: ":memory:" });

const withBots = <A, E>(harness: Harness, body: Effect.Effect<A, E, BotService.BotService>) =>
  body.pipe(Effect.provide(BotService.layer.pipe(Layer.provide(dependencies(harness)))));

const createInput = {
  id: BotId.make("bot:1"),
  threadId: botThreadId,
  name: "Product Coordinator",
  instructions: "Ship the roadmap.",
  maxConcurrentWorkers: 2,
};

const delegate = (harness: Harness, callerThreadId: string) =>
  Effect.gen(function* () {
    const guard = yield* BotDelegationGuard;
    return yield* guard.guard(
      ThreadId.make(callerThreadId),
      Ref.update(harness.dispatched, (commands) => [
        ...commands,
        { type: "delegated_task.request" } as OrchestrationV2ServerCommand,
      ]).pipe(Effect.as("dispatched" as const)),
    );
  });

describe("BotService", () => {
  it.effect("keeps a bot and its thread across a server restart", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      yield* withBots(
        harness,
        Effect.flatMap(BotService.BotService, (bots) => bots.create(createInput)),
      );
      const afterRestart = yield* withBots(
        harness,
        Effect.flatMap(BotService.BotService, (bots) => bots.list),
      );
      assert.deepStrictEqual(
        afterRestart.map((bot) => [bot.id, bot.threadId, bot.status, bot.maxConcurrentWorkers]),
        [[createInput.id, botThreadId, "active", 2]],
      );
      // The instructions reach the bot's own thread once, as an auditable message.
      const sent = yield* Ref.get(harness.sent);
      assert.strictEqual(sent.length, 1);
      assert.include(sent[0]?.text, "Ship the roadmap.");
    }).pipe(Effect.provide(sqlLayer)),
  );

  it.effect(
    "returns the same bot for a retried create and refuses a second bot on one thread",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* withBots(
          harness,
          Effect.gen(function* () {
            const bots = yield* BotService.BotService;
            const first = yield* bots.create(createInput);
            const retried = yield* bots.create(createInput);
            assert.strictEqual(retried.bot.createdAt, first.bot.createdAt);
            const second = yield* bots
              .create({ ...createInput, id: BotId.make("bot:2") })
              .pipe(Effect.exit);
            assert.isTrue(Exit.isFailure(second));
            assert.strictEqual((yield* bots.list).length, 1);
          }),
        );
        // A retried create after a delivered send sends nothing more.
        assert.strictEqual((yield* Ref.get(harness.sent)).length, 1);
      }).pipe(Effect.provide(sqlLayer)),
  );

  it.effect("sends instructions whose send failed on the next save, even unchanged", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      yield* withBots(
        harness,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          yield* bots.create(createInput);
          yield* Ref.set(harness.failNextSend, true);
          const failed = yield* bots
            .update({ id: createInput.id, instructions: "New plan." })
            .pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(failed));
          yield* bots.update({ id: createInput.id, instructions: "New plan." });
          const sent = yield* Ref.get(harness.sent);
          assert.strictEqual(sent.length, 2);
          assert.include(sent[1]?.text, "New plan.");
          // Once sent, saving the same instructions sends nothing.
          yield* bots.update({ id: createInput.id, instructions: "New plan." });
          assert.strictEqual((yield* Ref.get(harness.sent)).length, 2);
        }),
      );
    }).pipe(Effect.provide(sqlLayer)),
  );

  it.effect("refuses to make a subagent, a delegated task or an archived thread a bot", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      yield* Ref.set(harness.threads, [
        shell({ id: "thread:worker", parent: botThreadId, relationship: "subagent" }),
        shell({
          id: "thread:remote-task",
          delegatedFrom: { environmentId: "env:other", threadId: "thread:elsewhere" },
        }),
        shell({ id: "thread:archived", archived: true }),
      ]);
      yield* withBots(
        harness,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          for (const threadId of ["thread:worker", "thread:remote-task", "thread:archived"]) {
            const exit = yield* bots
              .create({
                ...createInput,
                id: BotId.make(`bot:${threadId}`),
                threadId: ThreadId.make(threadId),
              })
              .pipe(Effect.exit);
            assert.isTrue(Exit.isFailure(exit), threadId);
          }
        }),
      );
    }).pipe(Effect.provide(sqlLayer)),
  );

  it.effect("refuses to create bots while the Labs setting is off", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      yield* Ref.set(harness.botsEnabled, false);
      const exit = yield* withBots(
        harness,
        Effect.flatMap(BotService.BotService, (bots) => bots.create(createInput)),
      ).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
    }).pipe(Effect.provide(sqlLayer)),
  );

  it.effect(
    "pausing stops the bot's thread with its workers and refuses new workers until resumed",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness;
        yield* withBots(
          harness,
          Effect.gen(function* () {
            const bots = yield* BotService.BotService;
            yield* bots.create(createInput);
            yield* bots.setStatus({ id: createInput.id, status: "paused" });
            const stops = (yield* Ref.get(harness.dispatched)).filter(
              (command) => command.type === "thread.stop",
            );
            assert.deepStrictEqual(
              stops.map((command) => command.type === "thread.stop" && command.threadId),
              [botThreadId],
            );
            const refused = yield* delegate(harness, botThreadId).pipe(Effect.exit);
            assert.isTrue(Exit.isFailure(refused));
            // A paused bot gets new instructions only once it resumes.
            yield* bots.update({ id: createInput.id, instructions: "Hold the release." });
            assert.strictEqual((yield* Ref.get(harness.sent)).length, 1);
            yield* bots.setStatus({ id: createInput.id, status: "active" });
            assert.include((yield* Ref.get(harness.sent))[1]?.text, "Hold the release.");
            assert.strictEqual(yield* delegate(harness, botThreadId), "dispatched");
          }),
        );
      }).pipe(Effect.provide(sqlLayer)),
  );

  it.effect("counts only the bot's own live workers against its limit", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      yield* Ref.set(harness.threads, [
        shell({ id: botThreadId }),
        shell({
          id: "thread:w1",
          parent: botThreadId,
          relationship: "subagent",
          status: "running",
        }),
        // A nested worker belongs to the same bot.
        shell({
          id: "thread:w1-child",
          parent: "thread:w1",
          root: botThreadId,
          relationship: "subagent",
          status: "running",
        }),
        // Finished workers, forks and side chats do not count.
        shell({ id: "thread:done", parent: botThreadId, relationship: "subagent", status: "idle" }),
        shell({ id: "thread:fork", parent: botThreadId, relationship: "fork", status: "running" }),
        shell({
          id: "thread:side",
          parent: botThreadId,
          sideChat: true,
          status: "running",
        }),
      ]);
      yield* withBots(
        harness,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          yield* bots.create({ ...createInput, maxConcurrentWorkers: 3 });
          // Two live workers of three: a nested worker may still delegate.
          assert.strictEqual(yield* delegate(harness, "thread:w1-child"), "dispatched");
          yield* bots.update({ id: createInput.id, maxConcurrentWorkers: 2 });
          const refused = yield* delegate(harness, botThreadId).pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(refused));
          // The fork is an ordinary thread, not the bot's worker, so it is not limited.
          assert.strictEqual(yield* delegate(harness, "thread:fork"), "dispatched");
          // A task running in a linked environment counts too; a finished one does not.
          yield* bots.update({ id: createInput.id, maxConcurrentWorkers: 3 });
          yield* Ref.set(harness.remoteTasks, ["completed", "running"]);
          const remoteRefused = yield* delegate(harness, botThreadId).pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(remoteRefused));
        }),
      );
    }).pipe(Effect.provide(sqlLayer)),
  );

  it.effect("leaves delegation alone while bots are off and after a bot is unregistered", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness;
      yield* withBots(
        harness,
        Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          yield* bots.create(createInput);
          yield* bots.setStatus({ id: createInput.id, status: "paused" });
          yield* Ref.set(harness.botsEnabled, false);
          assert.strictEqual(yield* delegate(harness, botThreadId), "dispatched");
          yield* Ref.set(harness.botsEnabled, true);
          yield* bots.remove({ id: createInput.id });
          assert.strictEqual(yield* delegate(harness, botThreadId), "dispatched");
          assert.deepStrictEqual(yield* bots.list, []);
        }),
      );
      // Unregistering never touches the thread.
      assert.strictEqual((yield* Ref.get(harness.threads)).length, 1);
    }).pipe(Effect.provide(sqlLayer)),
  );
});
