import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type Bot, BotId } from "@t3tools/contracts/bots";
import { describe, expect, it } from "vite-plus/test";

import { botInboxItems, botThreadKeys, summarizeBots } from "./bots.ts";
import { threadKey } from "./entities.ts";

const local = EnvironmentId.make("env:local");
const remote = EnvironmentId.make("env:remote");
const projectId = ProjectId.make("project:1");

const bot = (id: string, threadId: string): Bot => ({
  id: BotId.make(id),
  projectId,
  threadId: ThreadId.make(threadId),
  name: id,
  role: "",
  instructions: "",
  status: "active",
  maxConcurrentWorkers: 4,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
});

function thread(
  id: string,
  options: {
    readonly environmentId?: EnvironmentId;
    readonly parent?: string;
    readonly relationship?: "fork" | "subagent";
    readonly run?: "running" | "completed" | "failed" | "interrupted";
    readonly approval?: boolean;
    readonly input?: boolean;
    readonly archived?: boolean;
    readonly updatedAt?: string;
    readonly delegatedFrom?: { readonly environmentId: EnvironmentId; readonly threadId: string };
  } = {},
) {
  return {
    environmentId: options.environmentId ?? local,
    id: ThreadId.make(id),
    projectId,
    title: id,
    lineage: {
      parentThreadId: options.parent === undefined ? null : ThreadId.make(options.parent),
      relationshipToParent: options.relationship ?? null,
      rootThreadId: ThreadId.make(options.parent ?? id),
    },
    delegatedFrom:
      options.delegatedFrom === undefined
        ? null
        : {
            environmentId: options.delegatedFrom.environmentId,
            threadId: ThreadId.make(options.delegatedFrom.threadId),
            title: "bot",
          },
    archivedAt: options.archived === true ? "2026-11-02T00:00:00.000Z" : null,
    hasPendingApprovals: options.approval === true,
    hasPendingUserInput: options.input === true,
    pendingUserInputAt: null,
    updatedAt: options.updatedAt ?? "2026-11-01T00:00:00.000Z",
    runtime: null,
    latestRun:
      options.run === undefined
        ? null
        : {
            runId: RunId.make(`run:${id}`),
            status: options.run,
            requestedAt: "2026-11-01T00:00:00.000Z",
            startedAt: null,
            completedAt: options.run === "running" ? null : "2026-11-01T01:00:00.000Z",
            assistantMessageId: null,
          },
  } as const;
}

describe("summarizeBots", () => {
  it("groups a hundred workers under their bot by state", () => {
    const workers = Array.from({ length: 100 }, (_, index) =>
      thread(`worker:${index}`, {
        parent: "thread:bot",
        relationship: "subagent",
        run:
          index < 4
            ? "running"
            : index === 4
              ? "failed"
              : index === 6
                ? "interrupted"
                : "completed",
        input: index === 5,
      }),
    );
    const [summary] = summarizeBots(
      [{ environmentId: local, bot: bot("bot", "thread:bot") }],
      [thread("thread:bot"), ...workers, ...workers.slice(0, 3)],
    );
    expect(summary?.thread?.id).toBe("thread:bot");
    expect(
      Object.fromEntries(
        Object.entries(summary?.workers ?? {}).map(([state, list]) => [state, list.length]),
      ),
    ).toEqual({ needs_you: 1, running: 4, failed: 1, stopped: 1, completed: 93 });
  });

  it("keeps forks, ordinary threads, archived workers and other bots' workers out", () => {
    const [first, second] = summarizeBots(
      [
        { environmentId: local, bot: bot("a", "thread:a") },
        { environmentId: local, bot: bot("b", "thread:b") },
      ],
      [
        thread("thread:a"),
        thread("thread:b"),
        thread("fork", { parent: "thread:a", relationship: "fork", run: "running" }),
        thread("plain", { run: "running" }),
        thread("old", { parent: "thread:a", relationship: "subagent", archived: true }),
        thread("b-worker", { parent: "thread:b", relationship: "subagent", run: "running" }),
      ],
    );
    expect(Object.values(first?.workers ?? {}).flat()).toEqual([]);
    expect(second?.workers.running.map((worker) => worker.id)).toEqual(["b-worker"]);
  });

  it("counts a task a linked environment runs for the bot", () => {
    const [summary] = summarizeBots(
      [{ environmentId: local, bot: bot("bot", "thread:bot") }],
      [
        thread("thread:bot"),
        thread("remote-task", {
          environmentId: remote,
          run: "running",
          delegatedFrom: { environmentId: local, threadId: "thread:bot" },
        }),
        // The same thread id in another environment is a different thread.
        thread("lookalike", {
          environmentId: remote,
          parent: "thread:bot",
          relationship: "subagent",
          run: "running",
        }),
      ],
    );
    expect(summary?.workers.running.map((worker) => worker.id)).toEqual(["remote-task"]);
    expect(botThreadKeys([{ environmentId: local, bot: bot("bot", "thread:bot") }])).toEqual(
      new Set([threadKey({ environmentId: local, threadId: ThreadId.make("thread:bot") })]),
    );
  });
});

describe("botInboxItems", () => {
  it("lists every pending approval and question across environments, oldest first, with its bot", () => {
    const threads = [
      thread("thread:bot"),
      thread("worker", {
        parent: "thread:bot",
        relationship: "subagent",
        approval: true,
        updatedAt: "2026-11-01T03:00:00.000Z",
      }),
      thread("other", {
        environmentId: remote,
        input: true,
        updatedAt: "2026-11-01T02:00:00.000Z",
      }),
      thread("archived", { input: true, archived: true }),
    ];
    const summaries = summarizeBots(
      [{ environmentId: local, bot: bot("bot", "thread:bot") }],
      threads,
    );
    expect(
      botInboxItems(threads, summaries).map((item) => [
        item.thread.id,
        item.kind,
        item.bot?.bot.id,
      ]),
    ).toEqual([
      ["other", "input", undefined],
      ["worker", "approval", "bot"],
    ]);
  });
});
