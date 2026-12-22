import { useEffect, useState } from "react";
import { GripIcon } from "../components/Icons";
import {
  getOverlayState,
  loadOverlaySettings,
  onOverlaySettingsChanged,
  onOverlayStateChanged,
} from "../tauriCommands";
import type { OverlaySettings, OverlayState } from "../types";
import { useTranscriptionSocket } from "../websocket";

export function OverlayView() {
  const { segments, interim } = useTranscriptionSocket();
  const [settings, setSettings] = useState<OverlaySettings>(() =>
    loadOverlaySettings()
  );
  const [overlayState, setOverlayState] = useState<OverlayState>({
    visible: true,
    click_through: false,
  });

  useEffect(() => {
    // html, body and #root all get the app background from styles.css;
    // every layer must be transparent for the desktop to show through.
    document.documentElement.classList.add("overlay-window");

    getOverlayState()
      .then(setOverlayState)
      .catch(() => {});

    let unlistenSettings: (() => void) | undefined;
    let unlistenState: (() => void) | undefined;

    onOverlaySettingsChanged(setSettings)
      .then((fn) => {
        unlistenSettings = fn;
      })
      .catch(() => {});

    onOverlayStateChanged(setOverlayState)
      .then((fn) => {
        unlistenState = fn;
      })
      .catch(() => {});

    return () => {
      unlistenSettings?.();
      unlistenState?.();
    };
  }, []);

  const visibleSegments = segments.slice(-settings.maxLines);

  return (
    <div
      className={`overlay-root${overlayState.click_through ? " locked" : ""}`}
      data-tauri-drag-region={!overlayState.click_through ? true : undefined}
      style={{
        fontSize: `${settings.fontSize}px`,
        // Locked = click-through: show only the (shadowed) text so the
        // overlay never hides what is behind it.
        background: overlayState.click_through
          ? "transparent"
          : `rgba(18, 19, 18, ${settings.opacity})`,
      }}
    >
      {!overlayState.click_through && (
        <div className="overlay-drag-bar" data-tauri-drag-region>
          <span className="row" style={{ gap: 4 }}>
            <GripIcon small />
            Draggable
          </span>
          <span className="mono">Ctrl+Shift+L to lock</span>
        </div>
      )}

      {visibleSegments.map((seg) => (
        <div key={seg.id}>{seg.text}</div>
      ))}
      {interim && <div className="overlay-interim">{interim}</div>}
    </div>
  );
}
