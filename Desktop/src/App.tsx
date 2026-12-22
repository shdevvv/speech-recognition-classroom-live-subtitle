import { useEffect, useState } from "react";
import { listFolders } from "./api";
import {
  FolderIcon,
  LibraryIcon,
  MicIcon,
  SlidersIcon,
} from "./components/Icons";
import { SplashScreen } from "./components/SplashScreen";
import type { Folder } from "./types";
import { EditorView } from "./views/EditorView";
import { LibraryView } from "./views/LibraryView";
import { LiveView } from "./views/LiveView";
import { OverlayView } from "./views/OverlayView";
import { SettingsView } from "./views/SettingsView";

export type AppTheme = "charcoal" | "paper" | "nordic";
type Tab = "live" | "library" | "settings";

const THEME_KEY = "tlc_theme";

function loadTheme(): AppTheme {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "paper" || saved === "nordic" || saved === "charcoal") {
    return saved;
  }
  return "charcoal";
}

function App() {
  if (window.location.hash === "#/overlay") {
    return <OverlayView />;
  }

  const [booting, setBooting] = useState(true);
  const [theme, setTheme] = useState<AppTheme>(() => loadTheme());
  const [tab, setTab] = useState<Tab>("live");
  const [folders, setFolders] = useState<Folder[]>([]);
  const [activeFolderId, setActiveFolderId] = useState<number | null>(null);
  const [selectedRecording, setSelectedRecording] = useState<{
    id: string;
    seekSec?: number;
    segmentId?: number;
  } | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  const refreshFolders = () => {
    listFolders()
      .then((res) => setFolders(res.folders))
      .catch(() => {});
  };

  useEffect(() => {
    refreshFolders();
  }, [tab, booting]);

  if (booting) {
    return <SplashScreen onDone={() => setBooting(false)} />;
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div>
          <div className="brand">
            <div className="brand-title">Live Classroom Subtitle</div>
            <div className="brand-sub">Local Whisper ASR</div>
          </div>

          <nav className="nav-list">
            <button
              className={`nav-btn ${tab === "live" && !selectedRecording ? "active" : ""}`}
              onClick={() => {
                setSelectedRecording(null);
                setTab("live");
              }}
            >
              <MicIcon />
              <span>Live</span>
            </button>
            <button
              className={`nav-btn ${tab === "library" || selectedRecording ? "active" : ""}`}
              onClick={() => {
                setSelectedRecording(null);
                setActiveFolderId(null);
                setTab("library");
              }}
            >
              <LibraryIcon />
              <span>Library</span>
            </button>
            <button
              className={`nav-btn ${tab === "settings" && !selectedRecording ? "active" : ""}`}
              onClick={() => {
                setSelectedRecording(null);
                setTab("settings");
              }}
            >
              <SlidersIcon />
              <span>Settings</span>
            </button>
          </nav>

          {folders.length > 0 && (
            <div className="sidebar-section">
              <div className="sidebar-label">Folders</div>
              <div className="nav-list">
                {folders.map((f) => (
                  <button
                    key={f.id}
                    className={`nav-btn ${
                      tab === "library" && !selectedRecording && activeFolderId === f.id
                        ? "active"
                        : ""
                    }`}
                    onClick={() => {
                      setSelectedRecording(null);
                      setActiveFolderId(f.id);
                      setTab("library");
                    }}
                  >
                    <FolderIcon small />
                    <span>{f.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="sidebar-footer mono">
          <span>Ctrl+Shift+R · Rec</span>
          <span>Ctrl+Shift+O · Overlay</span>
          <span>Ctrl+Shift+L · Lock</span>
        </div>
      </aside>

      <main className="main-area">
        {selectedRecording ? (
          <EditorView
            recordingId={selectedRecording.id}
            initialSeekSec={selectedRecording.seekSec}
            initialSegmentId={selectedRecording.segmentId}
            onBack={() => setSelectedRecording(null)}
          />
        ) : tab === "live" ? (
          <LiveView
            onSaved={(id) => {
              refreshFolders();
              setTab("library");
              setSelectedRecording({ id });
            }}
          />
        ) : tab === "library" ? (
          <LibraryView
            initialFolderId={activeFolderId}
            onFoldersChanged={refreshFolders}
            onOpenRecording={(id, seekSec, segmentId) =>
              setSelectedRecording({ id, seekSec, segmentId })
            }
          />
        ) : (
          <SettingsView theme={theme} onThemeChange={setTheme} />
        )}
      </main>
    </div>
  );
}

export default App;
