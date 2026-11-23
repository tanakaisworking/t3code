import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  DEFAULT_NOTIFICATION_VOLUME,
  hasDesktopNotifications,
  hasNotificationSound,
  NOTIFICATION_MODE_LABELS,
  NOTIFICATION_SOUND_KEY,
  NOTIFICATION_SOUND_SCHEMA,
  NOTIFICATION_VOLUME_KEY,
  NOTIFICATION_VOLUME_SCHEMA,
  playNotificationSound,
  unlockNotificationAudio,
} from "../../threadNotifications";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function NotificationSettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const mode = useScopedSettings((settings) => settings.notificationMode);
  const updateSettings = useUpdateScopedSettings();
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  return (
    <>
      <SettingsRow
        {...searchableSetting("thread-notifications")}
        description={
          permissionMessage ??
          gt(
            "System alerts when a thread finishes, fails, or needs input or approval. Applies to this device while T3 Code is open.",
          )
        }
        control={
          <Select
            value={mode}
            disabled={requesting}
            onValueChange={async (value) => {
              if (
                value !== "off" &&
                value !== "notifications" &&
                value !== "sound" &&
                value !== "notifications-and-sound"
              )
                return;
              setPermissionMessage(null);
              if (hasNotificationSound(value)) unlockNotificationAudio();
              if (hasDesktopNotifications(value)) {
                if (typeof Notification === "undefined" || !window.isSecureContext) {
                  setPermissionMessage(
                    gt(
                      "Notifications need a supported browser over HTTPS, or the desktop app. Sound only is still available.",
                    ),
                  );
                  return;
                }
                setRequesting(true);
                const permission = await settlePromise(() => Notification.requestPermission());
                setRequesting(false);
                if (permission._tag === "Failure") {
                  setPermissionMessage(
                    gt(
                      "Notifications are unavailable in this browser. Sound only is still available.",
                    ),
                  );
                  return;
                }
                if (permission.value !== "granted") {
                  setPermissionMessage(
                    gt(
                      "Allow notifications in your browser or system settings, then choose this option again. Sound only is still available.",
                    ),
                  );
                  return;
                }
              }
              updateSettings({ notificationMode: value });
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-56"
              aria-label={gt("Thread notifications")}
            >
              <SelectValue>{m(NOTIFICATION_MODE_LABELS[mode])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {Object.entries(NOTIFICATION_MODE_LABELS).map(([value, label]) => (
                <SelectItem key={value} hideIndicator value={value}>
                  {m(label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {hasNotificationSound(mode) ? <NotificationSoundSettings /> : null}
    </>
  );
}

const DEFAULT_SOUND_VALUE = "__t3-default";

/** custom: pick an OS alert sound (desktop) and a volume for notification sounds. */
function NotificationSoundSettings() {
  const gt = useGT();
  const [sound, setSound] = useLocalStorage(NOTIFICATION_SOUND_KEY, "", NOTIFICATION_SOUND_SCHEMA);
  const [volume, setVolume] = useLocalStorage(
    NOTIFICATION_VOLUME_KEY,
    DEFAULT_NOTIFICATION_VOLUME,
    NOTIFICATION_VOLUME_SCHEMA,
  );
  const [systemSounds, setSystemSounds] = useState<readonly string[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the OS sound list from the desktop process once while mounted.
  useEffect(() => {
    void window.desktopBridge
      ?.listSystemSounds()
      .then(setSystemSounds)
      .catch(() => undefined);
  }, []);
  const preview = () => {
    unlockNotificationAudio();
    void playNotificationSound("completion", () => true);
  };
  return (
    <>
      {systemSounds.length > 0 ? (
        <SettingsRow
          title={gt("Notification sound")}
          description={gt("T3 Code's own sounds, or a system alert sound.")}
          control={
            <Select
              value={sound === "" ? DEFAULT_SOUND_VALUE : sound}
              onValueChange={(value) => {
                if (typeof value !== "string") return;
                setSound(value === DEFAULT_SOUND_VALUE ? "" : value);
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-full sm:w-56"
                aria-label={gt("Notification sound")}
              >
                <SelectValue>{sound === "" ? gt("T3 Code default") : sound}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value={DEFAULT_SOUND_VALUE}>
                  {gt("T3 Code default")}
                </SelectItem>
                {systemSounds.map((name) => (
                  <SelectItem key={name} hideIndicator value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      ) : null}
      <SettingsRow
        title={gt("Notification volume")}
        description={gt("100% is the original level; raise it if alerts are hard to hear.")}
        control={
          <div className="flex w-full items-center gap-2 sm:w-56">
            <input
              type="range"
              min={0}
              max={4}
              step={0.25}
              value={volume}
              aria-label={gt("Notification volume")}
              className="min-w-0 flex-1 accent-primary"
              onChange={(event) => setVolume(Number(event.currentTarget.value))}
              onPointerUp={preview}
            />
            <span className="w-11 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
              {Math.round(volume * 100)}%
            </span>
            <Button size="compact" variant="outline" onClick={preview}>
              {gt("Test")}
            </Button>
          </div>
        }
      />
    </>
  );
}
