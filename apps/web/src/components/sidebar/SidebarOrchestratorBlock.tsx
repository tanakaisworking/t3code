import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { ListChecksIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import * as Schema from "effect/Schema";
import { useLocalStorage, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { Button } from "../ui/button";

// custom: one thread per device acts as the orchestrator, pinned above everything else.
const ORCHESTRATOR_THREAD_KEY = "t3code:orchestrator-thread";
const OrchestratorThreadSchema = Schema.NullOr(Schema.String);

export function useOrchestratorThreadKey(): string | null {
  return useLocalStorage(ORCHESTRATOR_THREAD_KEY, null, OrchestratorThreadSchema)[0];
}

export function setOrchestratorThreadKey(threadKey: string | null) {
  writeLocalStorageValue(ORCHESTRATOR_THREAD_KEY, threadKey, null, OrchestratorThreadSchema);
}

export const ORGANIZE_SESSIONS_PROMPT = [
  "セッションを整理して。T3 Code の t3_thread_list と t3_thread_read で、このスレッド以外の Settled されていないスレッドを読み、次の3つを短く出して。",
  "1. 止まっているタスク（承認待ち・入力待ち・途中で止まっている）と、進めるための次の一手",
  "2. 完了していそうで Settle してよいタスク（理由1行）",
  "3. 次に開くのがおすすめのセッション（多くて3つ、理由1行）",
  "スレッドはリンクで示して。Settle・メッセージ送信などの操作は、私が指示するまでしないで。",
].join("\n");

export function SidebarOrchestratorBlock(props: {
  thread: EnvironmentThreadShell;
  renderRow: (thread: EnvironmentThreadShell) => ReactNode;
  onOrganize: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <>
      <li className="list-none px-(--sidebar-row-content-inset) pt-1 pb-0.5 text-2xs font-medium text-muted-foreground">
        Orchestrator
      </li>
      {props.renderRow(props.thread)}
      <li className="list-none px-1 py-1">
        <Button
          size="compact"
          variant="outline"
          className="w-full"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void props.onOrganize().finally(() => setBusy(false));
          }}
        >
          <ListChecksIcon aria-hidden />
          セッションを整理
        </Button>
      </li>
      <li aria-hidden className="mx-2.5 my-1.5 h-px list-none bg-sidebar-border/60" />
    </>
  );
}
