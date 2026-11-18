// custom: extra windows that each show one thread, so several threads can be open side by side.
import * as Electron from "electron";

/** The thread each app window shows, by webContents id. The main window reports too. */
const shownThreadByContentsId = new Map<number, string | null>();
const threadWindowContentsIds = new Set<number>();

export function isThreadWindowSender(event: {
  readonly sender: { readonly id: number };
  readonly senderFrame?: unknown;
}): boolean {
  if (!threadWindowContentsIds.has(event.sender.id)) return false;
  const contents = Electron.webContents.fromId(event.sender.id);
  return contents !== undefined && contents.mainFrame === event.senderFrame;
}

export function reportShownThread(contentsId: number, threadKey: string | null): void {
  shownThreadByContentsId.set(contentsId, threadKey);
}

function revealWindow(window: Electron.BrowserWindow): void {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** Raises another window that shows the thread. False when none does. */
export function focusWindowShowingThread(threadKey: string, senderContentsId: number): boolean {
  for (const [contentsId, shown] of shownThreadByContentsId) {
    if (shown !== threadKey || contentsId === senderContentsId) continue;
    const contents = Electron.webContents.fromId(contentsId);
    const window = contents ? Electron.BrowserWindow.fromWebContents(contents) : null;
    if (!window || window.isDestroyed()) {
      shownThreadByContentsId.delete(contentsId);
      continue;
    }
    revealWindow(window);
    return true;
  }
  return false;
}

export interface ThreadWindowOptions {
  readonly applicationUrl: string;
  readonly routePath: string;
  readonly threadKey: string;
  readonly preloadPath: string;
  readonly title: string;
  readonly backgroundColor: string;
  readonly chrome: Pick<
    Electron.BrowserWindowConstructorOptions,
    "titleBarOverlay" | "titleBarStyle" | "trafficLightPosition" | "icon"
  >;
  readonly isSameOriginNavigation: (url: string) => boolean;
  readonly openExternal: (url: string) => void;
}

export function openThreadWindow(options: ThreadWindowOptions): void {
  const parent = Electron.BrowserWindow.getFocusedWindow();
  const bounds = parent?.getBounds();
  const window = new Electron.BrowserWindow({
    width: bounds ? Math.max(720, Math.round(bounds.width * 0.6)) : 1000,
    height: bounds?.height ?? 800,
    ...(bounds ? { x: bounds.x + 40, y: bounds.y + 40 } : {}),
    minWidth: 520,
    minHeight: 400,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: options.backgroundColor,
    title: options.title,
    ...options.chrome,
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The browser panel's guests are tied to the main window.
      webviewTag: false,
    },
  });
  const contentsId = window.webContents.id;
  threadWindowContentsIds.add(contentsId);
  shownThreadByContentsId.set(contentsId, options.threadKey);
  window.on("closed", () => {
    threadWindowContentsIds.delete(contentsId);
    shownThreadByContentsId.delete(contentsId);
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    options.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (options.isSameOriginNavigation(url)) return;
    event.preventDefault();
    options.openExternal(url);
  });
  window.once("ready-to-show", () => revealWindow(window));
  const url = new URL(options.routePath, options.applicationUrl);
  url.searchParams.set("window", "thread");
  void window.loadURL(url.toString()).catch(() => undefined);
}
