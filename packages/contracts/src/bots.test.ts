import { describe, expect, it } from "vite-plus/test";

import { EnvironmentId, ThreadId } from "./baseSchemas.ts";
import { botOwnerCandidate } from "./bots.ts";
import type { OrchestrationV2ThreadShell } from "./orchestrationV2.ts";

type Thread = Pick<OrchestrationV2ThreadShell, "id" | "lineage" | "delegatedFrom">;

const thread = (
  id: string,
  options: {
    readonly parent?: string;
    readonly relationship?: "fork" | "subagent";
    readonly sideChat?: boolean;
    readonly delegatedFrom?: { readonly environmentId: string; readonly threadId: string };
  } = {},
): Thread => ({
  id: ThreadId.make(id),
  lineage: {
    parentThreadId: options.parent === undefined ? null : ThreadId.make(options.parent),
    relationshipToParent: options.relationship ?? null,
    rootThreadId: ThreadId.make(options.parent ?? id),
    ...(options.sideChat === true ? { sideChat: true } : {}),
  },
  ...(options.delegatedFrom === undefined
    ? {}
    : {
        delegatedFrom: {
          environmentId: EnvironmentId.make(options.delegatedFrom.environmentId),
          threadId: ThreadId.make(options.delegatedFrom.threadId),
          title: "Bot",
        } as Thread["delegatedFrom"] & {},
      }),
});

const ownerOf = (target: Thread, threads: ReadonlyArray<Thread>) => {
  const byId = new Map(threads.map((candidate) => [candidate.id, candidate] as const));
  return botOwnerCandidate(target, (id) => byId.get(id));
};

describe("botOwnerCandidate", () => {
  const bot = thread("bot");
  const worker = thread("worker", { parent: "bot", relationship: "subagent" });
  const nested = thread("nested", { parent: "worker", relationship: "subagent" });

  it("names the listed thread above a subagent chain, however deep", () => {
    const threads = [bot, worker, nested];
    expect(ownerOf(worker, threads)).toEqual({ environmentId: null, threadId: bot.id });
    expect(ownerOf(nested, threads)).toEqual({ environmentId: null, threadId: bot.id });
  });

  it("claims nothing for listed threads, forks and side chats", () => {
    const fork = thread("fork", { parent: "bot", relationship: "fork" });
    const sideChat = thread("side", { parent: "bot", sideChat: true });
    const underSideChat = thread("under-side", { parent: "side", relationship: "subagent" });
    const threads = [bot, fork, sideChat, underSideChat];
    for (const target of [bot, fork, sideChat, underSideChat]) {
      expect(ownerOf(target, threads)).toBeNull();
    }
  });

  it("names the delegating thread in the other environment for a linked task and its subagents", () => {
    const task = thread("task", { delegatedFrom: { environmentId: "env:a", threadId: "bot" } });
    const taskChild = thread("task-child", { parent: "task", relationship: "subagent" });
    const owner = { environmentId: EnvironmentId.make("env:a"), threadId: bot.id };
    expect(ownerOf(task, [task, taskChild])).toEqual(owner);
    expect(ownerOf(taskChild, [task, taskChild])).toEqual(owner);
  });

  it("claims nothing when a parent is missing or the chain loops", () => {
    expect(ownerOf(nested, [nested])).toBeNull();
    const a = thread("a", { parent: "b", relationship: "subagent" });
    const b = thread("b", { parent: "a", relationship: "subagent" });
    expect(ownerOf(a, [a, b])).toBeNull();
  });
});
