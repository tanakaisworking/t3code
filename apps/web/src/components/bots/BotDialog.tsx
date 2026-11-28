import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type Bot,
  BOT_MAX_CONCURRENT_WORKERS_LIMIT,
  BotId,
  DEFAULT_BOT_MAX_CONCURRENT_WORKERS,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useEffect, useId, useState } from "react";
import { create } from "zustand";

import { randomUUID } from "../../lib/utils";
import { botAtoms } from "../../state/bots";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";

type BotDialogRequest =
  | { readonly mode: "create"; readonly threadRef: ScopedThreadRef; readonly title: string }
  | { readonly mode: "edit"; readonly threadRef: ScopedThreadRef; readonly bot: Bot };

const useRequest = create<{ request: BotDialogRequest | null }>(() => ({ request: null }));

/** Opens the dialog that makes a thread a bot, or edits the bot it already is. */
export function openBotDialog(request: BotDialogRequest) {
  useRequest.setState({ request });
}

const close = () => useRequest.setState({ request: null });

export function BotDialogHost() {
  const request = useRequest((state) => state.request);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the module-level request when the host unmounts, so a later mount does not reopen a stale dialog
  useEffect(() => close, []);
  return request === null ? null : <BotDialog key={dialogKey(request)} request={request} />;
}

const dialogKey = (request: BotDialogRequest) =>
  `${request.mode}:${request.threadRef.environmentId}:${request.threadRef.threadId}`;

function BotDialog({ request }: { readonly request: BotDialogRequest }) {
  const id = useId();
  const existing = request.mode === "edit" ? request.bot : null;
  const [name, setName] = useState(
    request.mode === "edit" ? request.bot.name : request.title.slice(0, 80),
  );
  const [role, setRole] = useState(existing?.role ?? "");
  const [instructions, setInstructions] = useState(existing?.instructions ?? "");
  const [maxWorkers, setMaxWorkers] = useState(
    existing?.maxConcurrentWorkers ?? DEFAULT_BOT_MAX_CONCURRENT_WORKERS,
  );
  // One id per dialog, so a retried save returns the same bot instead of making a second one.
  const [botId] = useState(() => BotId.make(randomUUID()));
  const [saving, setSaving] = useState(false);
  const createBot = useAtomCommand(botAtoms.createBot, { label: "bot create" });
  const updateBot = useAtomCommand(botAtoms.updateBot, { label: "bot update" });
  const environmentId = request.threadRef.environmentId;
  const trimmedName = name.trim();

  const save = async () => {
    if (saving || trimmedName === "") return;
    setSaving(true);
    const result =
      existing === null
        ? await createBot({
            environmentId,
            input: {
              id: botId,
              threadId: request.threadRef.threadId,
              name: trimmedName,
              role,
              instructions,
              maxConcurrentWorkers: maxWorkers,
            },
          })
        : await updateBot({
            environmentId,
            input: {
              id: existing.id,
              name: trimmedName,
              role,
              instructions,
              maxConcurrentWorkers: maxWorkers,
            },
          });
    setSaving(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: existing === null ? "Could not make the bot" : "Could not save the bot",
          description: error instanceof Error ? error.message : String(error),
        }),
      );
      return;
    }
    close();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>{existing === null ? "Make this thread a bot" : "Edit bot"}</DialogTitle>
            <DialogDescription>
              A bot keeps this thread as its conversation and delegates work to workers. Workers
              fold under the bot in the sidebar, and anything that needs you lands in Needs you.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${id}-name`}>Name</Label>
                <Input
                  id={`${id}-name`}
                  value={name}
                  maxLength={80}
                  onChange={(event) => setName(event.target.value)}
                  autoFocus
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${id}-role`}>Role</Label>
                <Input
                  id={`${id}-role`}
                  value={role}
                  maxLength={200}
                  placeholder="Product coordinator"
                  onChange={(event) => setRole(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${id}-instructions`}>Instructions (Markdown)</Label>
                <Textarea
                  id={`${id}-instructions`}
                  value={instructions}
                  maxLength={20_000}
                  rows={6}
                  placeholder="What this bot is responsible for, and how it should report back."
                  onChange={(event) => setInstructions(event.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Saving sends the role and instructions to the bot's thread as a message, so the
                  bot starts a turn when they change.
                </p>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${id}-max-workers`}>Workers at once</Label>
                <NumberField
                  id={`${id}-max-workers`}
                  value={maxWorkers}
                  min={1}
                  max={BOT_MAX_CONCURRENT_WORKERS_LIMIT}
                  onValueChange={(value) => {
                    if (value !== null) setMaxWorkers(Math.round(value));
                  }}
                >
                  <NumberFieldGroup>
                    <NumberFieldDecrement />
                    <NumberFieldInput />
                    <NumberFieldIncrement />
                  </NumberFieldGroup>
                </NumberField>
                <p className="text-xs text-muted-foreground">
                  The bot cannot start more workers than this until one finishes.
                </p>
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || trimmedName === ""}>
              {existing === null ? "Make bot" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
