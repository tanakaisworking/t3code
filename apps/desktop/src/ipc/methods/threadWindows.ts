// custom: open a thread in its own window, raise the window that shows one, and track what each shows.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../../electron/ElectronProtocol.ts";
import { parseSafeExternalUrl } from "../../electron/ElectronShell.ts";
import * as ElectronTheme from "../../electron/ElectronTheme.ts";
import {
  getWindowTitleBarOptions,
  isSameOriginRendererNavigation,
} from "../../window/DesktopWindow.ts";
import * as ThreadWindows from "../../window/ThreadWindows.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const ThreadWindowInput = Schema.Struct({
  routePath: Schema.String,
  threadKey: Schema.String,
});

export const openThreadWindow = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPEN_THREAD_WINDOW_CHANNEL,
  payload: ThreadWindowInput,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.threadWindows.open")(function* (input, event) {
    if (event === undefined) return;
    // Only app routes, never another origin.
    if (!input.routePath.startsWith("/") || input.routePath.startsWith("//")) return;
    if (ThreadWindows.focusWindowShowingThread(input.threadKey, event.sender.id)) return;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const dark = yield* (yield* ElectronTheme.ElectronTheme).shouldUseDarkColors;
    const applicationUrl = getDesktopUrl(environment.isDevelopment);
    ThreadWindows.openThreadWindow({
      applicationUrl,
      routePath: input.routePath,
      threadKey: input.threadKey,
      preloadPath: environment.preloadPath,
      title: environment.displayName,
      backgroundColor: dark ? "#000000" : "#ffffff",
      chrome: getWindowTitleBarOptions(dark, environment.platform),
      isSameOriginNavigation: (navigationUrl) =>
        isSameOriginRendererNavigation({ applicationUrl, navigationUrl }),
      openExternal: (url) => {
        if (Option.isSome(parseSafeExternalUrl(url))) void Electron.shell.openExternal(url);
      },
    });
  }),
});

export const focusThreadWindow = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.FOCUS_THREAD_WINDOW_CHANNEL,
  payload: Schema.String,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.threadWindows.focus")(function* (threadKey, event) {
    if (event === undefined) return false;
    return ThreadWindows.focusWindowShowingThread(threadKey, event.sender.id);
  }),
});

export const reportShownThread = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.REPORT_SHOWN_THREAD_CHANNEL,
  payload: Schema.NullOr(Schema.String),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.threadWindows.report")(function* (threadKey, event) {
    if (event !== undefined) ThreadWindows.reportShownThread(event.sender.id, threadKey);
  }),
});
