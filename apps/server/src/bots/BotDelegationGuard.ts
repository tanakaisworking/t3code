import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class BotDelegationRefused extends Schema.TaggedError<BotDelegationRefused>()(
  "BotDelegationRefused",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

export interface BotDelegationGuardShape {
  /**
   * Runs `dispatch` for a delegation from `callerThreadId` unless that thread works for a paused
   * bot or the bot already runs its worker limit. Checks and dispatch share one lock per bot.
   */
  readonly guard: <A, E, R>(
    callerThreadId: ThreadId,
    dispatch: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | BotDelegationRefused, R>;
}

/** Defaults to no guard, so servers and tests without bots delegate as before. */
export const BotDelegationGuard = Context.Reference<BotDelegationGuardShape>(
  "t3/bots/BotDelegationGuard",
  { defaultValue: () => ({ guard: (_callerThreadId, dispatch) => dispatch }) },
);
