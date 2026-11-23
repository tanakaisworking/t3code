/* oxlint-disable t3code/no-untranslated-copy -- custom fork UI, kept untranslated */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as Schema from "effect/Schema";
import { EllipsisIcon, ListChecksIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useLocalStorage, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

// custom: one thread per device acts as the orchestrator, pinned above everything else.
const ORCHESTRATOR_THREAD_KEY = "t3code:orchestrator-thread";
const OrchestratorThreadSchema = Schema.NullOr(Schema.String);

export function useOrchestratorThreadKey(): string | null {
  return useLocalStorage(ORCHESTRATOR_THREAD_KEY, null, OrchestratorThreadSchema)[0];
}

export function setOrchestratorThreadKey(threadKey: string | null) {
  writeLocalStorageValue(ORCHESTRATOR_THREAD_KEY, threadKey, null, OrchestratorThreadSchema);
}

// The button sends a saved prompt to the orchestrator; both its label and prompt are editable.
const ORCHESTRATOR_ACTION_KEY = "t3code:orchestrator-action";
const OrchestratorActionSchema = Schema.Struct({ label: Schema.String, prompt: Schema.String });
type OrchestratorAction = typeof OrchestratorActionSchema.Type;
const DEFAULT_ACTION: OrchestratorAction = {
  label: "セッションを整理",
  prompt: [
    "セッションを整理して。T3 Code の t3_thread_list と t3_thread_read で、このスレッド以外の Settled されていないスレッドを読み、次の3つを短く出して。",
    "1. 止まっているタスク（承認待ち・入力待ち・途中で止まっている）と、進めるための次の一手",
    "2. 完了していそうで Settle してよいタスク（理由1行）",
    "3. 次に開くのがおすすめのセッション（多くて3つ、理由1行）",
    "スレッドはリンクで示して。Settle・メッセージ送信などの操作は、私が指示するまでしないで。",
  ].join("\n"),
};

export function SidebarOrchestratorBlock(props: {
  thread: EnvironmentThreadShell;
  renderRow: (thread: EnvironmentThreadShell) => ReactNode;
  onSendPrompt: (prompt: string) => Promise<void>;
}) {
  const [action, setAction] = useLocalStorage(
    ORCHESTRATOR_ACTION_KEY,
    DEFAULT_ACTION,
    OrchestratorActionSchema,
  );
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<OrchestratorAction | null>(null);
  return (
    <>
      <li className="list-none px-(--sidebar-row-content-inset) pt-1 pb-0.5 text-2xs font-medium text-muted-foreground">
        Orchestrator
      </li>
      {props.renderRow(props.thread)}
      <li className="flex list-none gap-1 px-1 py-1">
        <Button
          size="compact"
          variant="outline"
          className="min-w-0 flex-1"
          disabled={busy || action.prompt.trim() === ""}
          onClick={() => {
            setBusy(true);
            void props.onSendPrompt(action.prompt).finally(() => setBusy(false));
          }}
        >
          <ListChecksIcon aria-hidden />
          <span className="truncate">{action.label || DEFAULT_ACTION.label}</span>
        </Button>
        <Button
          size="compact"
          variant="outline"
          aria-label="Edit button prompt"
          onClick={() => setEditing(action)}
        >
          <EllipsisIcon aria-hidden />
        </Button>
      </li>
      <li aria-hidden className="mx-2.5 my-1.5 h-px list-none bg-sidebar-border/60" />
      {editing ? (
        <Dialog open onOpenChange={(open) => !open && setEditing(null)}>
          <DialogPopup className="max-w-xl">
            <DialogHeader>
              <DialogTitle>ボタンのプロンプト</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="flex flex-col gap-3">
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  ボタン名
                  <Input
                    value={editing.label}
                    onChange={(event) => setEditing({ ...editing, label: event.target.value })}
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  送るプロンプト
                  <Textarea
                    rows={10}
                    value={editing.prompt}
                    onChange={(event) => setEditing({ ...editing, prompt: event.target.value })}
                  />
                </label>
              </div>
            </DialogPanel>
            <DialogFooter variant="bare" className="sm:justify-between">
              <Button variant="ghost" onClick={() => setEditing(DEFAULT_ACTION)}>
                初期値に戻す
              </Button>
              <div className="flex gap-2">
                <Button variant="ghost" onClick={() => setEditing(null)}>
                  キャンセル
                </Button>
                <Button
                  onClick={() => {
                    setAction(editing);
                    setEditing(null);
                  }}
                >
                  保存
                </Button>
              </div>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}
