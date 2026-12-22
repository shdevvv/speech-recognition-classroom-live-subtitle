import { useEffect, useRef, useState } from "react";
import {
  discardRecord,
  getAudioDevices,
  getLanguages,
  getSessionState,
  listFolders,
  pauseRecord,
  resumeRecord,
  saveDraft,
  setAudioConfig,
  setLanguage,
  startRecord,
  stopRecord,
} from "../api";
import {
  CopyIcon,
  PauseIcon,
  PlayIcon,
  StopIcon,
  VolumeIcon,
} from "../components/Icons";
import { onToggleRecordingHotkey, toggleOverlay } from "../tauriCommands";
import type {
  AudioDevicesResponse,
  CaptureMode,
  Folder,
  LanguageOption,
} from "../types";
import { useTranscriptionSocket } from "../websocket";

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function LiveView({
  onSaved,
}: {
  onSaved: (recordingId: string) => void;
}) {
  const { connected, status, segments, interim, detectedLanguage, rms } =
    useTranscriptionSocket();

  const [devices, setDevices] = useState<AudioDevicesResponse | null>(null);
  const [captureMode, setCaptureMode] = useState<CaptureMode>("mic");
  const [micDevice, setMicDevice] = useState<number | null>(null);
  const [loopbackDevice, setLoopbackDevice] = useState<number | null>(null);
  const [languages, setLanguages] = useState<LanguageOption[]>([]);
  const [selectedLanguage, setSelectedLanguage] = useState("auto");
  const [folders, setFolders] = useState<Folder[]>([]);

  const [title, setTitle] = useState("");
  const [folderId, setFolderId] = useState<number | null>(null);
  const [tagsInput, setTagsInput] = useState("");
  const [saveAudio, setSaveAudio] = useState(true);
  const [saveTranscript, setSaveTranscript] = useState(true);
  const [message, setMessage] = useState("");
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  // Load (or reload) backend data whenever the WebSocket (re)connects. The
  // backend only accepts connections after the Whisper model has loaded, so
  // this also covers the app opening before the backend is ready.
  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    Promise.all([
      getAudioDevices(),
      getLanguages(),
      getSessionState(),
      listFolders(),
    ])
      .then(([devRes, langRes, stateRes, folderRes]) => {
        if (cancelled) return;
        setDevices(devRes);
        setLanguages(langRes.languages);
        setSelectedLanguage(langRes.current);
        setCaptureMode(stateRes.audio_config.capture_mode);
        setMicDevice(stateRes.audio_config.mic_device);
        setLoopbackDevice(stateRes.audio_config.loopback_device);
        setFolders(folderRes.folders);
        setMessage("");
      })
      .catch((err) => {
        if (!cancelled) setMessage(String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [connected]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [segments.length, interim]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    onToggleRecordingHotkey(() => {
      if (status === "recording") {
        void pauseRecord();
      } else if (status === "paused") {
        void resumeRecord();
      } else {
        void startRecord();
      }
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, [status]);

  const showNotice = (text: string) => {
    setMessage(text);
    setTimeout(() => setMessage((cur) => (cur === text ? "" : cur)), 2500);
  };

  const handleAudioConfigChange = async (next: {
    capture_mode?: CaptureMode;
    mic_device?: number | null;
    loopback_device?: number | null;
  }) => {
    try {
      const updated = await setAudioConfig(next);
      setCaptureMode(updated.capture_mode);
      setMicDevice(updated.mic_device);
      setLoopbackDevice(updated.loopback_device);
    } catch (err) {
      showNotice(String(err));
    }
  };

  const handleLanguageChange = async (lang: string) => {
    setSelectedLanguage(lang);
    await setLanguage(lang);
  };

  const handleCopy = async () => {
    const full = [...segments.map((s) => s.text), interim]
      .filter(Boolean)
      .join(" ");
    await navigator.clipboard.writeText(full);
    showNotice("Transcript copied to clipboard");
  };

  const handleSaveDraft = async () => {
    try {
      const tags = tagsInput
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const saved = await saveDraft({
        title,
        save_audio: saveAudio,
        save_transcript: saveTranscript,
        folder_id: folderId,
        tags,
      });
      setTitle("");
      setTagsInput("");
      onSaved(saved.id);
    } catch (err) {
      showNotice(String(err));
    }
  };

  const levelPct = Math.round(Math.min(1, rms * 4) * 100);

  return (
    <>
      <div className="view-scroll">
        <div className="view-stack">
          <div className="page-header">
            <h2 className="page-title">Live Transcription</h2>
            <div className="row">
              <span className="muted mono" style={{ fontSize: 12 }}>
                {connected ? "Connected" : "Reconnecting..."} ·{" "}
                {detectedLanguage ? detectedLanguage.toUpperCase() : "AUTO"}
              </span>
              <button
                className="btn"
                onClick={() => void toggleOverlay().catch(() => {})}
              >
                Toggle Overlay
              </button>
            </div>
          </div>

          <div className="panel">
            <div className="grid-3">
              <div className="field">
                <span className="field-label">Audio Source</span>
                <div className="segmented">
                  {(["mic", "system", "mixed"] as CaptureMode[]).map((mode) => (
                    <button
                      key={mode}
                      className={`segmented-btn ${captureMode === mode ? "active" : ""}`}
                      disabled={
                        mode !== "mic" && !devices?.supports_loopback
                      }
                      onClick={() =>
                        void handleAudioConfigChange({ capture_mode: mode })
                      }
                    >
                      {mode === "mic"
                        ? "Mic"
                        : mode === "system"
                        ? "System"
                        : "Mixed"}
                    </button>
                  ))}
                </div>
              </div>

              <label className="field">
                <span className="field-label">Microphone</span>
                <select
                  className="select"
                  value={micDevice ?? ""}
                  onChange={(e) =>
                    void handleAudioConfigChange({
                      mic_device: e.target.value
                        ? Number(e.target.value)
                        : null,
                    })
                  }
                >
                  <option value="">Default Microphone</option>
                  {devices?.mics.map((d) => (
                    <option key={d.index} value={d.index}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span className="field-label">Language</span>
                <select
                  className="select"
                  value={selectedLanguage}
                  onChange={(e) => void handleLanguageChange(e.target.value)}
                >
                  {languages.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {captureMode !== "mic" && (
              <div style={{ marginTop: 12 }}>
                <label className="field">
                  <span className="field-label">System Audio (WASAPI Loopback)</span>
                  <select
                    className="select"
                    value={loopbackDevice ?? ""}
                    disabled={!devices?.supports_loopback}
                    onChange={(e) =>
                      void handleAudioConfigChange({
                        loopback_device: e.target.value
                          ? Number(e.target.value)
                          : null,
                      })
                    }
                  >
                    <option value="">Default System Output</option>
                    {devices?.loopbacks.map((d) => (
                      <option key={d.index} value={d.index}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
          </div>

          {status === "draft" && (
            <div className="panel">
              <div className="panel-header">
                <span style={{ color: "var(--text)", fontWeight: 500 }}>
                  Save Draft Recording
                </span>
                <span className="mono">{segments.length} segments</span>
              </div>
              <div className="grid-3">
                <input
                  className="input"
                  placeholder="Recording title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
                <select
                  className="select"
                  value={folderId ?? ""}
                  onChange={(e) =>
                    setFolderId(e.target.value ? Number(e.target.value) : null)
                  }
                >
                  <option value="">No folder</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
                <input
                  className="input"
                  placeholder="Tags (comma-separated)"
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                />
              </div>
              <div className="row-between" style={{ marginTop: 12 }}>
                <div className="row">
                  <label className="row" style={{ fontSize: 12, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={saveAudio}
                      onChange={(e) => setSaveAudio(e.target.checked)}
                    />
                    Save Audio (.wav)
                  </label>
                  <label className="row" style={{ fontSize: 12, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={saveTranscript}
                      onChange={(e) => setSaveTranscript(e.target.checked)}
                    />
                    Save Transcript
                  </label>
                </div>
                <div className="row">
                  <button
                    className="btn btn-ghost"
                    onClick={() => void discardRecord()}
                  >
                    Discard
                  </button>
                  <button
                    className="btn btn-primary"
                    onClick={() => void handleSaveDraft()}
                    disabled={!saveAudio && !saveTranscript}
                  >
                    Save to Library
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="panel transcript-sheet">
            <div className="panel-header">
              <span>Transcript</span>
              <span className="row" style={{ gap: 6 }}>
                {status === "recording" && <span className="rec-dot" />}
                <span style={{ textTransform: "capitalize" }}>{status}</span>
              </span>
            </div>

            {segments.map((seg) => (
              <div key={seg.id} className="transcript-line">
                <span className="timestamp-label mono">
                  {formatTime(seg.start_sec)}
                </span>
                <span>{seg.text}</span>
              </div>
            ))}

            {interim && (
              <div className="transcript-line interim">
                <span className="timestamp-label mono">live</span>
                <span>{interim}</span>
              </div>
            )}

            {segments.length === 0 && !interim && (
              <p className="muted" style={{ fontSize: 13, margin: "24px 0" }}>
                Press Start to begin live transcription.
              </p>
            )}
            <div ref={transcriptEndRef} />
          </div>
        </div>
      </div>

      {message && <div className="status-banner">{message}</div>}

      <div className="transport-dock">
        <div className="row">
          {status !== "recording" ? (
            <button
              className="btn btn-primary"
              onClick={() =>
                void (status === "paused" ? resumeRecord() : startRecord())
              }
            >
              <PlayIcon small />
              <span>{status === "paused" ? "Resume" : "Start"}</span>
            </button>
          ) : (
            <button className="btn" onClick={() => void pauseRecord()}>
              <PauseIcon small />
              <span>Pause</span>
            </button>
          )}
          <button
            className="btn"
            onClick={() => void stopRecord()}
            disabled={status !== "recording" && status !== "paused"}
          >
            <StopIcon small />
            <span>Stop</span>
          </button>
          <button
            className="btn btn-ghost"
            onClick={() => void discardRecord()}
          >
            Clear
          </button>
          <button className="btn btn-ghost" onClick={() => void handleCopy()}>
            <CopyIcon small />
            <span>Copy</span>
          </button>
        </div>

        <div className="meter-wrap">
          <VolumeIcon small />
          <div className="meter-track">
            <div className="meter-fill" style={{ width: `${levelPct}%` }} />
          </div>
          <span className="mono" style={{ minWidth: 32 }}>
            {levelPct}%
          </span>
        </div>
      </div>
    </>
  );
}
