import argparse
import csv
import statistics
import threading
import time
import wave
from pathlib import Path
from typing import Any

import numpy as np

import backend.app.transcriber as transcriber_module
from backend.app.config import AudioConfig, WhisperConfig
from backend.app.transcriber import Transcriber
from backend.app.whisper_engine import WhisperEngine

RATE = 16000
TARGET_MS = 1500
SAMPLE_FILE = Path(__file__).with_name("sampleAudio.wav")
RESULTS_DIR = Path(__file__).parent / "results"


def load_audio(path: Path) -> np.ndarray:
    with wave.open(str(path), "rb") as w:
        channels = w.getnchannels()
        rate = w.getframerate()
        raw = w.readframes(w.getnframes())
    audio = np.frombuffer(raw, dtype=np.int16).reshape(-1, channels).mean(axis=1) / 32768.0
    if rate != RATE:
        target = round(len(audio) * RATE / rate)
        audio = np.interp(np.linspace(0, len(audio) - 1, target), np.arange(len(audio)), audio)
    return audio.astype(np.float32)


class FileCapture:
    audio = np.zeros(0, dtype=np.float32)
    started = 0.0
    finished = threading.Event()

    def __init__(self, config: AudioConfig, on_chunk, on_level=None) -> None:
        self.config = config
        self.on_chunk = on_chunk
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._play, daemon=True)

    def _play(self) -> None:
        chunk = self.config.chunk
        FileCapture.started = time.perf_counter()
        for pos in range(0, len(self.audio), chunk):
            if self._stop.is_set():
                return
            delay = FileCapture.started + (pos + chunk) / RATE - time.perf_counter()
            if delay > 0:
                time.sleep(delay)
            self.on_chunk(self.audio[pos:pos + chunk].copy())
        FileCapture.finished.set()

    def __enter__(self) -> "FileCapture":
        self._thread.start()
        return self

    def __exit__(self, *exc: Any) -> None:
        self._stop.set()
        self._thread.join()


class TimedEngine:
    def __init__(self, engine: WhisperEngine) -> None:
        self.engine = engine
        self.last_ms: int | None = None

    @property
    def language(self) -> str:
        return self.engine.language

    def _timed(self, method, audio: np.ndarray, prev_text: str):
        started = time.perf_counter()
        result = method(audio, prev_text=prev_text)
        self.last_ms = int((time.perf_counter() - started) * 1000)
        return result

    def transcribe(self, audio: np.ndarray, prev_text: str = "") -> tuple[str, float, str | None]:
        return self._timed(self.engine.transcribe, audio, prev_text)

    def transcribe_words(
        self, audio: np.ndarray, prev_text: str = ""
    ) -> tuple[list[tuple[float, float, str]], str | None]:
        return self._timed(self.engine.transcribe_words, audio, prev_text)


def load_engine(model: str, language: str) -> WhisperEngine:
    engine = WhisperEngine(WhisperConfig(model_size=model, language=language))
    engine.load()
    engine.transcribe(np.zeros(RATE, dtype=np.float32))
    return engine


def format_transcript(segments: list[dict[str, Any]]) -> str:
    return "\n".join(f"[{s['start_sec']:7.2f} - {s['end_sec']:7.2f}] {s['text']}" for s in segments)


def run(audio: np.ndarray, engine: WhisperEngine) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    timed = TimedEngine(engine)
    processing: list[int] = []
    end_to_end: list[int] = []
    live = threading.Event()
    live.set()

    def on_event(event: dict[str, Any]) -> None:
        if live.is_set() and event["type"] == "transcript_update" and timed.last_ms is not None:
            received_at = time.perf_counter() - FileCapture.started
            processing.append(timed.last_ms)
            end_to_end.append(int((received_at - tr.duration_sec) * 1000))

    FileCapture.audio = audio
    FileCapture.finished.clear()
    transcriber_module.AudioCaptureStream = FileCapture
    tr = Transcriber(engine=timed, on_event=on_event)
    tr.start()
    FileCapture.finished.wait()
    time.sleep(1.0)
    live.clear()
    tr.stop()

    row = {
        "model": engine.config.model_size,
        "audio_sec": round(len(audio) / RATE, 1),
        "updates": len(processing),
        "processing_mean_ms": int(statistics.mean(processing)),
        "processing_p95_ms": int(np.percentile(processing, 95)),
        "e2e_mean_ms": int(statistics.mean(end_to_end)),
        "e2e_p95_ms": int(np.percentile(end_to_end, 95)),
        "e2e_max_ms": max(end_to_end),
        "under_target_pct": round(100 * sum(v < TARGET_MS for v in end_to_end) / len(end_to_end), 1),
    }
    return row, list(tr._segments)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--audio", type=Path, default=SAMPLE_FILE)
    p.add_argument("--seconds", type=float)
    p.add_argument("--model", default="small")
    p.add_argument("--language", default="id")
    p.add_argument("--label", default="latency")
    args = p.parse_args()

    audio = load_audio(args.audio)
    if args.seconds:
        audio = audio[: int(args.seconds * RATE)]

    row, segments = run(audio, load_engine(args.model, args.language))
    print(row)

    out_dir = RESULTS_DIR / args.label
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "transcript.txt").write_text(format_transcript(segments), encoding="utf-8")
    with open(out_dir / "latency.csv", "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=row.keys())
        writer.writeheader()
        writer.writerow(row)
    print(f"Saved {out_dir}")


if __name__ == "__main__":
    main()
