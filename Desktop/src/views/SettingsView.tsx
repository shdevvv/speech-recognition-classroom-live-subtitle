import { useEffect, useState } from "react";
import type { AppTheme } from "../App";
import {
  getHotkeys,
  getOverlayState,
  loadOverlaySettings,
  onOverlayStateChanged,
  saveOverlaySettings,
  setOverlayClickThrough,
  snapOverlay,
  toggleOverlay,
  updateHotkeys,
} from "../tauriCommands";
import type {
  HotkeyConfig,
  OverlaySettings,
  OverlayState,
  SnapPosition,
} from "../types";

const SNAP_POSITIONS: SnapPosition[] = [
  "top-left",
  "top-center",
  "top-right",
  "bottom-left",
  "bottom-center",
  "bottom-right",
];

const THEMES: Array<{
  id: AppTheme;
  label: string;
  swatches: string[];
}> = [
  {
    id: "charcoal",
    label: "Studio Charcoal",
    swatches: ["#161615", "#1e1e1c", "#f0efe9", "#5fa37a"],
  },
  {
    id: "paper",
    label: "Editorial Paper",
    swatches: ["#f7f5f0", "#ffffff", "#2c5243", "#1c1d1b"],
  },
  {
    id: "nordic",
    label: "Nordic Slate",
    swatches: ["#202429", "#272c32", "#eceff2", "#68a68f"],
  },
];

export function SettingsView({
  theme,
  onThemeChange,
}: {
  theme: AppTheme;
  onThemeChange: (next: AppTheme) => void;
}) {
  const [overlayState, setOverlayState] = useState<OverlayState>({
    visible: false,
    click_through: false,
  });
  const [settings, setSettings] = useState<OverlaySettings>(() =>
    loadOverlaySettings()
  );
  const [hotkeys, setHotkeys] = useState<HotkeyConfig>({
    toggle_recording: "Ctrl+Shift+R",
    toggle_overlay: "Ctrl+Shift+O",
    toggle_click_through: "Ctrl+Shift+L",
  });
  const [message, setMessage] = useState("");

  useEffect(() => {
    getOverlayState()
      .then(setOverlayState)
      .catch(() => {});
    getHotkeys()
      .then(setHotkeys)
      .catch(() => {});

    let unlisten: (() => void) | undefined;
    onOverlayStateChanged(setOverlayState)
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, []);

  const showNotice = (msg: string) => {
    setMessage(msg);
    setTimeout(() => setMessage((cur) => (cur === msg ? "" : cur)), 2500);
  };

  const updateSetting = (patch: Partial<OverlaySettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    void saveOverlaySettings(next);
  };

  const handleSaveHotkeys = async () => {
    try {
      const updated = await updateHotkeys(hotkeys);
      setHotkeys(updated);
      showNotice("Global hotkeys updated");
    } catch (err) {
      showNotice(String(err));
    }
  };

  return (
    <>
      <div className="view-scroll">
        <div className="view-stack">
          <div className="page-header">
            <h2 className="page-title">Settings</h2>
          </div>

          <div className="panel">
            <div className="panel-header">
              <span>Appearance</span>
              <span>Theme Palette</span>
            </div>
            <div className="theme-grid">
              {THEMES.map((t) => (
                <button
                  key={t.id}
                  className={`theme-option ${theme === t.id ? "active" : ""}`}
                  onClick={() => onThemeChange(t.id)}
                >
                  <span style={{ fontSize: 13, fontWeight: 500 }}>{t.label}</span>
                  <div className="swatch-row">
                    {t.swatches.map((hex) => (
                      <span
                        key={hex}
                        className="swatch"
                        style={{ background: hex }}
                      />
                    ))}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="grid-2">
            <div
              className="panel"
              style={{ display: "flex", flexDirection: "column", gap: 14 }}
            >
              <div className="panel-header" style={{ marginBottom: 0 }}>
                <span>Overlay Window</span>
                <span>{overlayState.visible ? "Visible" : "Hidden"}</span>
              </div>

              <div className="row">
                <button
                  className="btn btn-primary"
                  onClick={() =>
                    void toggleOverlay()
                      .then(setOverlayState)
                      .catch((e) => showNotice(String(e)))
                  }
                >
                  {overlayState.visible ? "Hide Overlay" : "Show Overlay"}
                </button>
                <label className="row" style={{ fontSize: 12, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={overlayState.click_through}
                    onChange={(e) =>
                      void setOverlayClickThrough(e.target.checked)
                        .then(setOverlayState)
                        .catch((err) => showNotice(String(err)))
                    }
                  />
                  Click-through mode
                </label>
              </div>

              <label className="field">
                <div className="row-between">
                  <span className="field-label">Font Size</span>
                  <span className="mono">{settings.fontSize}px</span>
                </div>
                <input
                  type="range"
                  min={14}
                  max={48}
                  value={settings.fontSize}
                  onChange={(e) =>
                    updateSetting({ fontSize: Number(e.target.value) })
                  }
                />
              </label>

              <label className="field">
                <div className="row-between">
                  <span className="field-label">Background Opacity</span>
                  <span className="mono">
                    {Math.round(settings.opacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={settings.opacity}
                  onChange={(e) =>
                    updateSetting({ opacity: Number(e.target.value) })
                  }
                />
              </label>

              <label className="field">
                <div className="row-between">
                  <span className="field-label">Max Visible Lines</span>
                  <span className="mono">{settings.maxLines}</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={8}
                  value={settings.maxLines}
                  onChange={(e) =>
                    updateSetting({ maxLines: Number(e.target.value) })
                  }
                />
              </label>

              <div className="field">
                <span className="field-label">Snap Position</span>
                <div className="row">
                  {SNAP_POSITIONS.map((pos) => (
                    <button
                      key={pos}
                      className="btn"
                      onClick={() =>
                        void snapOverlay(pos).catch((e) =>
                          showNotice(String(e))
                        )
                      }
                    >
                      {pos}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div
              className="panel"
              style={{ display: "flex", flexDirection: "column", gap: 14 }}
            >
              <div className="panel-header" style={{ marginBottom: 0 }}>
                <span>Global Hotkeys</span>
                <span>System-wide</span>
              </div>

              <label className="field">
                <span className="field-label">Start / Pause Recording</span>
                <input
                  className="input mono"
                  value={hotkeys.toggle_recording}
                  onChange={(e) =>
                    setHotkeys({
                      ...hotkeys,
                      toggle_recording: e.target.value,
                    })
                  }
                />
              </label>

              <label className="field">
                <span className="field-label">Toggle Overlay Visibility</span>
                <input
                  className="input mono"
                  value={hotkeys.toggle_overlay}
                  onChange={(e) =>
                    setHotkeys({ ...hotkeys, toggle_overlay: e.target.value })
                  }
                />
              </label>

              <label className="field">
                <span className="field-label">Toggle Click-Through</span>
                <input
                  className="input mono"
                  value={hotkeys.toggle_click_through}
                  onChange={(e) =>
                    setHotkeys({
                      ...hotkeys,
                      toggle_click_through: e.target.value,
                    })
                  }
                />
              </label>

              <div>
                <button
                  className="btn btn-primary"
                  onClick={() => void handleSaveHotkeys()}
                >
                  Save Hotkeys
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {message && <div className="status-banner">{message}</div>}
    </>
  );
}
