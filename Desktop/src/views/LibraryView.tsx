import { useEffect, useRef, useState } from "react";
import {
  createFolder,
  deleteFolder,
  deleteRecording,
  deleteRecordingAudio,
  getStorageSummary,
  listFolders,
  listRecordings,
  listTags,
  updateRecording,
} from "../api";
import {
  EditIcon,
  SearchIcon,
  StarIcon,
  TrashIcon,
} from "../components/Icons";
import type {
  Folder,
  RecordingSummary,
  StorageSummary,
  TagItem,
} from "../types";

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024))
  );
  return `${(bytes / 1024 ** idx).toFixed(1)} ${units[idx]}`;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function LibraryView({
  initialFolderId = null,
  onFoldersChanged,
  onOpenRecording,
}: {
  initialFolderId?: number | null;
  onFoldersChanged?: () => void;
  onOpenRecording: (id: string, seekSec?: number, segmentId?: number) => void;
}) {
  const [recordings, setRecordings] = useState<RecordingSummary[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [storage, setStorage] = useState<StorageSummary | null>(null);

  const [q, setQ] = useState("");
  const [folderId, setFolderId] = useState<number | null>(initialFolderId);
  const [tag, setTag] = useState("");
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [audioFilter, setAudioFilter] = useState<"all" | "with" | "without">(
    "all"
  );
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [minDuration, setMinDuration] = useState("");
  const [maxDuration, setMaxDuration] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");

  useEffect(() => {
    setFolderId(initialFolderId);
  }, [initialFolderId]);

  const [loadError, setLoadError] = useState("");
  // Only the newest request may update state, so a slow response (e.g. from
  // an earlier search keystroke) never overwrites a newer one.
  const requestSeq = useRef(0);

  /** Reload the library. Never throws; returns false if the backend failed. */
  const refresh = async (): Promise<boolean> => {
    const seq = ++requestSeq.current;
    try {
      const [recRes, folderRes, tagRes, storageRes] = await Promise.all([
        listRecordings({
          q: q || undefined,
          folder_id: folderId,
          tag: tag || undefined,
          favorite: favoriteOnly ? true : undefined,
          has_audio: audioFilter === "all" ? undefined : audioFilter === "with",
          date_from: dateFrom || undefined,
          date_to: dateTo || undefined,
          min_duration: minDuration ? Number(minDuration) : undefined,
          max_duration: maxDuration ? Number(maxDuration) : undefined,
        }),
        listFolders(),
        listTags(),
        getStorageSummary(),
      ]);
      if (seq !== requestSeq.current) return true;
      setRecordings(recRes.recordings);
      setFolders(folderRes.folders);
      setTags(tagRes.tags);
      setStorage(storageRes);
      setLoadError("");
      return true;
    } catch (err) {
      if (seq === requestSeq.current) setLoadError(String(err));
      return false;
    }
  };

  // Load on mount and whenever a filter changes. If the backend is not up
  // yet (e.g. still loading the Whisper model), retry every 2 s until it is.
  useEffect(() => {
    let cancelled = false;
    let retryTimer: number | undefined;
    const load = async () => {
      const ok = await refresh();
      if (!ok && !cancelled) retryTimer = window.setTimeout(load, 2000);
    };
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
    };
  }, [
    q,
    folderId,
    tag,
    favoriteOnly,
    audioFilter,
    dateFrom,
    dateTo,
    minDuration,
    maxDuration,
  ]);

  const handleCreateFolder = async () => {
    if (!newFolderName.trim()) return;
    await createFolder(newFolderName.trim());
    setNewFolderName("");
    await refresh();
    onFoldersChanged?.();
  };

  return (
    <div className="view-scroll">
      <div className="view-stack">
        <div className="page-header">
          <h2 className="page-title">Library</h2>
          {storage && (
            <span className="muted mono" style={{ fontSize: 12 }}>
              {storage.total_recordings} items · {storage.recordings_with_audio}{" "}
              audio · {formatBytes(storage.total_audio_bytes)}
            </span>
          )}
        </div>

        {loadError && (
          <p className="muted" role="status" style={{ fontSize: 12, margin: 0 }}>
            Can't reach the local backend at 127.0.0.1:8000 yet. Retrying…
          </p>
        )}

        {/* Search & Primary Filters */}
        <div className="row">
          <div className="search-wrap">
            <span className="search-icon">
              <SearchIcon small />
            </span>
            <input
              className="input input-surface"
              placeholder="Search transcripts..."
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>

          <select
            className="select input-surface"
            value={folderId ?? ""}
            onChange={(e) =>
              setFolderId(e.target.value ? Number(e.target.value) : null)
            }
          >
            <option value="">All Folders</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} ({f.recording_count})
              </option>
            ))}
          </select>

          <select
            className="select input-surface"
            value={tag}
            onChange={(e) => setTag(e.target.value)}
          >
            <option value="">All Tags</option>
            {tags.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name} ({t.recording_count})
              </option>
            ))}
          </select>

          <select
            className="select input-surface"
            value={audioFilter}
            onChange={(e) =>
              setAudioFilter(e.target.value as "all" | "with" | "without")
            }
          >
            <option value="all">All Types</option>
            <option value="with">With Audio</option>
            <option value="without">Transcript Only</option>
          </select>

          <button
            className={`btn ${favoriteOnly ? "btn-primary" : ""}`}
            onClick={() => setFavoriteOnly(!favoriteOnly)}
          >
            <StarIcon small filled={favoriteOnly} />
            <span>Favorites</span>
          </button>

          <button
            className="btn btn-ghost"
            onClick={() => setShowAdvanced(!showAdvanced)}
          >
            {showAdvanced ? "Hide Filters" : "More"}
          </button>
        </div>

        {/* Collapsible Advanced Filters & Folder Management */}
        {showAdvanced && (
          <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="row">
              <label className="field">
                <span className="field-label">Date From</span>
                <input
                  className="input"
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                />
              </label>
              <label className="field">
                <span className="field-label">Date To</span>
                <input
                  className="input"
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                />
              </label>
              <label className="field">
                <span className="field-label">Min Duration (s)</span>
                <input
                  className="input"
                  type="number"
                  style={{ width: 100 }}
                  value={minDuration}
                  onChange={(e) => setMinDuration(e.target.value)}
                />
              </label>
              <label className="field">
                <span className="field-label">Max Duration (s)</span>
                <input
                  className="input"
                  type="number"
                  style={{ width: 100 }}
                  value={maxDuration}
                  onChange={(e) => setMaxDuration(e.target.value)}
                />
              </label>
            </div>

            <div className="row" style={{ borderTop: "1px solid var(--border)", paddingTop: 10 }}>
              <input
                className="input"
                placeholder="New folder name"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
              />
              <button className="btn" onClick={() => void handleCreateFolder()}>
                Add Folder
              </button>
              {folders.map((f) => (
                <span key={f.id} className="tag-chip row" style={{ gap: 6 }}>
                  {f.name}
                  <button
                    style={{
                      border: "none",
                      background: "transparent",
                      cursor: "pointer",
                      padding: 0,
                      color: "var(--muted)",
                    }}
                    title={`Delete folder ${f.name}`}
                    onClick={async () => {
                      await deleteFolder(f.id);
                      if (folderId === f.id) setFolderId(null);
                      await refresh();
                      onFoldersChanged?.();
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Recording Cards (4px radius, white outline/solid star, Edit icon, Trash icon-only for audio) */}
        <div className="recording-list">
          {recordings.map((rec) => (
            <article key={rec.id} className="recording-card">
              <div className="recording-card-top">
                <div className="recording-main">
                  <div className="recording-title-row">
                    <button
                      className="star-btn"
                      title={
                        rec.is_favorite
                          ? "Remove from favorites"
                          : "Add to favorites"
                      }
                      aria-label="Toggle favorite"
                      onClick={async () => {
                        await updateRecording(rec.id, {
                          is_favorite: !rec.is_favorite,
                        });
                        await refresh();
                      }}
                    >
                      <StarIcon small filled={rec.is_favorite} />
                    </button>
                    <button
                      className="recording-title-btn"
                      onClick={() => onOpenRecording(rec.id)}
                    >
                      {rec.title}
                    </button>
                  </div>

                  <div className="recording-meta">
                    <span className="mono">{rec.created_at.slice(0, 10)}</span>
                    <span>·</span>
                    <span className="mono">
                      {formatDuration(rec.duration_sec)}
                    </span>
                    {rec.folder_name && (
                      <>
                        <span>·</span>
                        <span>{rec.folder_name}</span>
                      </>
                    )}
                    {rec.tags.map((t) => (
                      <span key={t} className="tag-chip">
                        {t}
                      </span>
                    ))}
                    <span>·</span>
                    <span className="mono">
                      {rec.has_audio
                        ? formatBytes(rec.audio_size_bytes)
                        : "Transcript only"}
                    </span>
                  </div>
                </div>

                <div className="recording-actions">
                  <button
                    className="btn"
                    title="Open and edit transcript"
                    onClick={() => onOpenRecording(rec.id)}
                  >
                    <EditIcon small />
                    <span>Edit</span>
                  </button>

                  {rec.has_audio && (
                    <button
                      className="btn btn-icon btn-ghost"
                      title="Delete audio, keep transcript"
                      aria-label="Delete audio, keep transcript"
                      onClick={async () => {
                        await deleteRecordingAudio(rec.id);
                        await refresh();
                      }}
                    >
                      <TrashIcon small />
                    </button>
                  )}

                  <button
                    className="btn btn-ghost"
                    title="Delete entire recording"
                    onClick={async () => {
                      await deleteRecording(rec.id);
                      await refresh();
                    }}
                  >
                    Remove
                  </button>
                </div>
              </div>

              {rec.matches && rec.matches.length > 0 && (
                <div className="matches-box">
                  {rec.matches.map((m) => (
                    <div key={m.segment_id} className="match-row">
                      <button
                        className="btn mono"
                        style={{ padding: "2px 6px", fontSize: 11 }}
                        onClick={() =>
                          onOpenRecording(rec.id, m.start_sec, m.segment_id)
                        }
                      >
                        {formatDuration(m.start_sec)}
                      </button>
                      <span
                        className="match-snippet muted"
                        dangerouslySetInnerHTML={{ __html: m.snippet }}
                      />
                    </div>
                  ))}
                </div>
              )}
            </article>
          ))}

          {recordings.length === 0 && (
            <div className="panel" style={{ textAlign: "center", padding: 32 }}>
              <span className="muted">No recordings found.</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
