import { useEffect, useState } from "react";
import { API_BASE } from "../api";

const TITLE = "Live Classroom Subtitle";
// While the backend is not ready, typing pauses halfway through the title.
const PAUSE_AT = Math.ceil(TITLE.length / 2);
const TYPE_MS = 70;
const HOLD_MS = 450;
const POLL_MS = 1000;

const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** True once the backend answers its health check with the model loaded. */
function useBackendReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready) return;
    let cancelled = false;
    let timer: number | undefined;
    const check = async () => {
      try {
        const res = await fetch(`${API_BASE}/`);
        const body = (await res.json()) as { model_loaded?: boolean };
        if (!cancelled && res.ok && body.model_loaded !== false) {
          setReady(true);
          return;
        }
      } catch {
        // Backend not listening yet: keep polling.
      }
      if (!cancelled) timer = window.setTimeout(check, POLL_MS);
    };
    void check();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [ready]);
  return ready;
}

/**
 * Full-window loading screen. Types the app title, stops in the middle while
 * the local backend is still starting, finishes once it is ready, then calls
 * onDone.
 */
export function SplashScreen({ onDone }: { onDone: () => void }) {
  const ready = useBackendReady();
  const [typed, setTyped] = useState(0);

  useEffect(() => {
    const limit = ready ? TITLE.length : PAUSE_AT;
    if (reducedMotion()) {
      setTyped(limit);
      return;
    }
    if (typed >= limit) return;
    const t = window.setTimeout(() => setTyped((n) => n + 1), TYPE_MS);
    return () => window.clearTimeout(t);
  }, [typed, ready]);

  const finished = ready && typed >= TITLE.length;

  useEffect(() => {
    if (!finished) return;
    const t = window.setTimeout(onDone, HOLD_MS);
    return () => window.clearTimeout(t);
  }, [finished, onDone]);

  return (
    <div className="splash" role="status" aria-label={TITLE}>
      <h1 className="splash-title" aria-hidden="true">
        {TITLE.slice(0, typed)}
        <span className={`splash-caret${finished ? " done" : ""}`} />
      </h1>
      <p className="splash-note">
        {ready
          ? "Speech engine ready"
          : "Starting the local speech engine…"}
      </p>
    </div>
  );
}
