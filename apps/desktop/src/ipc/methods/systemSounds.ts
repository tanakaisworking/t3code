// @effect-diagnostics nodeBuiltinImport:off -- This platform boundary reads the OS sound folders and runs afplay.
// custom: list the OS alert sounds and play one at a chosen volume (macOS only).
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const SOUND_EXTENSIONS = new Set([".aiff", ".aif", ".wav", ".caf", ".mp3", ".m4a"]);

async function soundFiles(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const dir of ["/System/Library/Sounds", NodePath.join(NodeOS.homedir(), "Library/Sounds")]) {
    const names = await NodeFSP.readdir(dir).catch(() => [] as string[]);
    for (const name of names) {
      const extension = NodePath.extname(name);
      if (!SOUND_EXTENSIONS.has(extension.toLowerCase())) continue;
      files.set(name.slice(0, -extension.length), NodePath.join(dir, name));
    }
  }
  return files;
}

export const listSystemSounds = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LIST_SYSTEM_SOUNDS_CHANNEL,
  payload: Schema.Undefined,
  result: Schema.Array(Schema.String),
  handler: Effect.fn("desktop.ipc.systemSounds.list")(function* () {
    const files = yield* Effect.promise(soundFiles);
    return [...files.keys()].toSorted((left, right) => left.localeCompare(right));
  }),
});

export const playSystemSound = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PLAY_SYSTEM_SOUND_CHANNEL,
  payload: Schema.Struct({ name: Schema.String, volume: Schema.Number }),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.systemSounds.play")(function* (input) {
    // Only names from the listed folders, so the renderer cannot point afplay at other files.
    const path = (yield* Effect.promise(soundFiles)).get(input.name);
    if (path === undefined) return;
    const volume = Math.min(Math.max(input.volume, 0), 4);
    const child = NodeChildProcess.spawn("/usr/bin/afplay", ["-v", volume.toFixed(2), path], {
      stdio: "ignore",
    });
    child.on("error", () => undefined);
    child.unref();
  }),
});
