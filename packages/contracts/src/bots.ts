import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  ForwardCompatibleArray,
  IsoDateTime,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { isListedThreadLineage, type OrchestrationV2ThreadShell } from "./orchestrationV2.ts";

/**
 * Bots (Labs): a persistent coordinator bound to one top-level thread. The thread holds the bot's
 * conversation, provider and model; its delegated subagents are the bot's workers.
 */
export const BotId = TrimmedNonEmptyString.pipe(Schema.brand("BotId"));
export type BotId = typeof BotId.Type;

export const BotStatus = Schema.Literals(["active", "paused"]);
export type BotStatus = typeof BotStatus.Type;

export const BOT_MAX_CONCURRENT_WORKERS_LIMIT = 32;
export const DEFAULT_BOT_MAX_CONCURRENT_WORKERS = 4;

const BotName = TrimmedNonEmptyString.check(Schema.isMaxLength(80));
const BotRole = Schema.String.check(Schema.isMaxLength(200));
const BotInstructions = Schema.String.check(Schema.isMaxLength(20_000));
const BotMaxConcurrentWorkers = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: BOT_MAX_CONCURRENT_WORKERS_LIMIT }),
);

export const Bot = Schema.Struct({
  id: BotId,
  projectId: ProjectId,
  /** The bot's own thread. One bot per thread. */
  threadId: ThreadId,
  name: BotName,
  role: BotRole,
  /** Markdown the bot works by; sent into its thread when set or changed. */
  instructions: BotInstructions,
  status: BotStatus,
  /** New delegations are refused while this many workers are live. */
  maxConcurrentWorkers: BotMaxConcurrentWorkers,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Bot = typeof Bot.Type;

export const BotListResult = Schema.Struct({
  bots: ForwardCompatibleArray(Bot),
});
export type BotListResult = typeof BotListResult.Type;

export const BotCreateInput = Schema.Struct({
  /** Client-chosen, so a retried create returns the same bot instead of a second one. */
  id: BotId,
  threadId: ThreadId,
  name: BotName,
  role: Schema.optional(BotRole),
  instructions: Schema.optional(BotInstructions),
  maxConcurrentWorkers: Schema.optional(BotMaxConcurrentWorkers),
});
export type BotCreateInput = typeof BotCreateInput.Type;

export const BotUpdateInput = Schema.Struct({
  id: BotId,
  name: Schema.optional(BotName),
  role: Schema.optional(BotRole),
  instructions: Schema.optional(BotInstructions),
  maxConcurrentWorkers: Schema.optional(BotMaxConcurrentWorkers),
});
export type BotUpdateInput = typeof BotUpdateInput.Type;

export const BotSetStatusInput = Schema.Struct({
  id: BotId,
  status: BotStatus,
});
export type BotSetStatusInput = typeof BotSetStatusInput.Type;

export const BotDeleteInput = Schema.Struct({ id: BotId });
export type BotDeleteInput = typeof BotDeleteInput.Type;

export const BotMutationResult = Schema.Struct({ bot: Bot });
export type BotMutationResult = typeof BotMutationResult.Type;

export const BotDeleteResult = Schema.Struct({ id: BotId });
export type BotDeleteResult = typeof BotDeleteResult.Type;

export class BotError extends Schema.TaggedError<BotError>()("BotError", {
  message: Schema.String,
  botId: Schema.optional(BotId),
  cause: Schema.optional(Schema.Defect()),
}) {}

type BotLineageThread = Pick<OrchestrationV2ThreadShell, "id" | "lineage"> & {
  readonly delegatedFrom?: OrchestrationV2ThreadShell["delegatedFrom"] | null;
};

/** The thread whose bot would own `thread` as a worker: a thread in a linked environment when the work was delegated from there. */
export type BotOwnerCandidate =
  | { readonly environmentId: null; readonly threadId: ThreadId }
  | { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

const MAX_BOT_LINEAGE_DEPTH = 64;

/**
 * Walks `thread`'s subagent parents to the first listed ancestor. A worker of the thread at the
 * top is a subagent under it; a top with `delegatedFrom` is itself a task another environment
 * delegated, owned by the thread there. Forks and ordinary threads own nothing. Missing parents
 * and cycles resolve to null, so unrelated threads are never claimed.
 */
export function botOwnerCandidate(
  thread: BotLineageThread,
  lookup: (threadId: ThreadId) => BotLineageThread | undefined,
): BotOwnerCandidate | null {
  const visited = new Set<ThreadId>();
  let current = thread;
  for (let depth = 0; depth < MAX_BOT_LINEAGE_DEPTH; depth += 1) {
    if (visited.has(current.id)) return null;
    visited.add(current.id);
    if (isListedThreadLineage(current.lineage)) {
      if (current.delegatedFrom != null) {
        return {
          environmentId: current.delegatedFrom.environmentId,
          threadId: current.delegatedFrom.threadId,
        };
      }
      return current.id === thread.id ? null : { environmentId: null, threadId: current.id };
    }
    if (current.lineage.relationshipToParent !== "subagent") return null;
    const parentId = current.lineage.parentThreadId;
    if (parentId === null) return null;
    const parent = lookup(parentId);
    if (parent === undefined) return null;
    current = parent;
  }
  return null;
}
