import logging
import queue
import threading
import wave
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal

import numpy as np

from .audio_capture import AudioCaptureStream
from .config import AudioConfig, CaptureMode
from .whisper_engine import WhisperEngine

logger = logging.getLogger(__name__)

CONTEXT_CHAR_LIMIT = 200
CARRY_SECONDS = 1.0
SessionStatus = Literal["idle", "recording", "paused", "draft"]


def _join_words(words: list[tuple[float, float, str]]) -> str:
    return " ".join(w[2].strip() for w in words if w[2].strip())


class Transcriber:
    """Captures audio in a background thread and emits timestamped live transcript events."""

    def __init__(
        self,
        engine: WhisperEngine,
        on_event: Callable[[dict[str, Any]], None],
        audio_config: AudioConfig | None = None,
        on_error: Callable[[Exception], None] | None = None,
    ) -> None:
        self.engine = engine
        self.on_event = on_event
        self.config = audio_config or AudioConfig()
        self.on_error = on_error

        self._thread: threading.Thread | None = None
        self._status: SessionStatus = "idle"
        self._recording = False
        self._paused = False
        self._audio_queue: queue.Queue[np.ndarray] = queue.Queue()

        self._frames: list[np.ndarray] = []
        self._total_samples = 0
        self._segments: list[dict[str, Any]] = []
        self._interim_text = ""
        self._detected_language: str | None = None

        self._buffer = np.zeros(0, dtype=np.float32)
        self._buffer_start_sample = 0
        self._new_frames = 0

    @property
    def status(self) -> SessionStatus:
        return self._status

    @property
    def is_recording(self) -> bool:
        return self._recording

    @property
    def duration_sec(self) -> float:
        return round(self._total_samples / self.config.rate, 2)

    @property
    def full_text(self) -> str:
        return " ".join(seg["text"] for seg in self._segments).strip()

    def get_snapshot(self) -> dict[str, Any]:
        """Return current session state and transcript snapshot for newly connected clients."""
        return {
            "status": self._status,
            "segments": list(self._segments),
            "interim": self._interim_text,
            "detected_language": self._detected_language,
            "duration_sec": self.duration_sec,
            "has_audio": len(self._frames) > 0,
            "has_transcript": len(self._segments) > 0,
        }

    def get_draft_data(self) -> dict[str, Any]:
        """Return all data needed to persist the current draft recording."""
        return {
            "duration_sec": self.duration_sec,
            "language": self._detected_language or self.engine.language,
            "segments": [dict(seg) for seg in self._segments],
            "has_audio": len(self._frames) > 0,
            "has_transcript": len(self._segments) > 0,
        }

    def update_audio_config(
        self,
        capture_mode: CaptureMode | None = None,
        mic_device: int | None = None,
        loopback_device: int | None = None,
        update_mic: bool = False,
        update_loopback: bool = False,
    ) -> dict[str, Any]:
        """Update capture mode and/or device indices."""
        if capture_mode is not None:
            self.config.capture_mode = capture_mode
        if update_mic:
            self.config.mic_device = mic_device
        if update_loopback:
            self.config.loopback_device = loopback_device

        return {
            "capture_mode": self.config.capture_mode,
            "mic_device": self.config.mic_device,
            "loopback_device": self.config.loopback_device,
        }

    def start(self) -> None:
        """Start or resume recording."""
        if self._recording:
            if self._paused:
                self.resume()
            return

        if self._thread is not None:
            self._thread.join()

        self._recording = True
        self._paused = False
        self._set_status("recording")
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
        self._thread.start()

    def pause(self) -> None:
        """Pause audio ingestion without ending the session."""
        if not self._recording or self._paused:
            return
        self._paused = True
        self._set_status("paused")

    def resume(self) -> None:
        """Resume a paused recording session."""
        if not self._recording or not self._paused:
            return
        self._paused = False
        self._set_status("recording")

    def stop(self) -> None:
        """Stop recording and move into 'draft' (if data exists) or 'idle'."""
        if not self._recording:
            return
        self._recording = False
        self._paused = False
        if self._thread is not None:
            self._thread.join()
            self._thread = None

        next_status: SessionStatus = (
            "draft" if (self._frames or self._segments) else "idle"
        )
        self._set_status(next_status)

    def clear_data(self) -> None:
        """Stop recording and discard all accumulated audio and transcript segments."""
        self._recording = False
        self._paused = False
        if self._thread is not None:
            self._thread.join()
            self._thread = None

        self._audio_queue = queue.Queue()
        self._frames = []
        self._total_samples = 0
        self._segments = []
        self._interim_text = ""
        self._detected_language = None
        self._reset_buffer()

        self._set_status("idle")
        self._emit_transcript()

    def save_audio(self, output_path: Path) -> int:
        """Write recorded 16-bit mono PCM audio to output_path and return file size in bytes."""
        frames = list(self._frames)
        if not frames:
            return 0

        output_path.parent.mkdir(parents=True, exist_ok=True)
        pcm = np.concatenate(frames)
        with wave.open(str(output_path), "wb") as wav_file:
            wav_file.setnchannels(self.config.channels)
            wav_file.setsampwidth(self.config.sample_width)
            wav_file.setframerate(self.config.rate)
            wav_file.writeframes(pcm.tobytes())

        size_bytes = output_path.stat().st_size
        logger.info("Saved WAV audio (%d bytes) to %s", size_bytes, output_path)
        return size_bytes

    def _set_status(self, status: SessionStatus) -> None:
        self._status = status
        self.on_event({"type": "session_state", "status": status})

    def _emit_transcript(self) -> None:
        self.on_event(
            {
                "type": "transcript_update",
                "segments": list(self._segments),
                "interim": self._interim_text,
                "detected_language": self._detected_language,
            }
        )

    def _on_audio_chunk(self, mono_chunk: np.ndarray) -> None:
        if not self._paused and self._recording:
            self._audio_queue.put(mono_chunk)

    def _on_audio_level(self, rms: float, peak: float) -> None:
        if not self._paused and self._recording:
            self.on_event({"type": "audio_level", "rms": rms, "peak": peak})

    def _keep_audio(self, audio: np.ndarray) -> None:
        pcm16 = (np.clip(audio, -1.0, 1.0) * 32767).astype(np.int16)
        self._frames.append(pcm16)
        self._total_samples += len(audio)

    def _reset_buffer(self) -> None:
        self._buffer = np.zeros(0, dtype=np.float32)
        self._buffer_start_sample = self._total_samples
        self._new_frames = 0

    def _drain_audio_queue(self, timeout: float = 0.25) -> np.ndarray | None:
        try:
            chunks = [self._audio_queue.get(timeout=timeout)]
        except queue.Empty:
            return None

        while not self._audio_queue.empty():
            chunks.append(self._audio_queue.get_nowait())

        return np.concatenate(chunks)

    def _append_segment(self, text: str, start_sec: float, end_sec: float) -> None:
        segment = {
            "id": len(self._segments) + 1,
            "start_sec": round(max(0.0, start_sec), 2),
            "end_sec": round(max(start_sec, end_sec), 2),
            "text": text.strip(),
        }
        self._segments.append(segment)

    def _process_buffer(self) -> None:
        duration = len(self._buffer) / self.config.rate
        if (
            self._new_frames < self.config.step_frames
            or duration < self.config.min_seconds
        ):
            return

        self._new_frames = 0
        prev_context = self.full_text[-CONTEXT_CHAR_LIMIT:]
        words, detected_lang = self.engine.transcribe_words(
            self._buffer, prev_text=prev_context
        )
        if detected_lang:
            self._detected_language = detected_lang

        text = _join_words(words)
        if not text:
            if len(self._buffer) > self.config.rate:
                trimmed = len(self._buffer) - self.config.rate
                self._buffer = self._buffer[-self.config.rate :]
                self._buffer_start_sample += trimmed
            return

        last_end = words[-1][1]
        paused = (duration - last_end) >= self.config.pause_seconds
        too_long = duration >= self.config.max_seconds
        start_sec = self._buffer_start_sample / self.config.rate

        if paused:
            end_sec = start_sec + duration
            self._append_segment(text, start_sec, end_sec)
            self._interim_text = ""
            self._reset_buffer()
        elif too_long:
            settled = [w for w in words if w[1] <= duration - CARRY_SECONDS]
            if not settled:
                settled = words
            cut_sec = duration if settled is words else settled[-1][1]
            self._append_segment(_join_words(settled), start_sec, start_sec + cut_sec)
            self._interim_text = _join_words(words[len(settled):])
            self._drop_buffer_head(cut_sec)
        else:
            self._interim_text = text
        self._emit_transcript()

    def _drop_buffer_head(self, seconds: float) -> None:
        cut = min(len(self._buffer), int(seconds * self.config.rate))
        self._buffer = self._buffer[cut:]
        self._buffer_start_sample += cut
        if len(self._buffer) == 0:
            self._reset_buffer()

    def _flush_remaining_audio(self) -> None:
        leftovers: list[np.ndarray] = []
        while not self._audio_queue.empty():
            leftovers.append(self._audio_queue.get_nowait())

        if leftovers:
            last_audio = np.concatenate(leftovers)
            if len(self._buffer) == 0:
                self._buffer_start_sample = self._total_samples
            self._keep_audio(last_audio)
            self._buffer = np.concatenate([self._buffer, last_audio])

        if len(self._buffer) > 0:
            prev_context = self.full_text[-CONTEXT_CHAR_LIMIT:]
            text, _, detected_lang = self.engine.transcribe(
                self._buffer, prev_text=prev_context
            )
            if detected_lang:
                self._detected_language = detected_lang
            if text:
                start_sec = self._buffer_start_sample / self.config.rate
                end_sec = (
                    self._buffer_start_sample + len(self._buffer)
                ) / self.config.rate
                self._append_segment(text, start_sec, end_sec)

        self._interim_text = ""
        self._emit_transcript()

    def _run_loop(self) -> None:
        try:
            with AudioCaptureStream(
                config=self.config,
                on_chunk=self._on_audio_chunk,
                on_level=self._on_audio_level,
            ):
                logger.info(
                    "Recording started (mode=%s)", self.config.capture_mode
                )
                while self._recording:
                    new_audio = self._drain_audio_queue()
                    if new_audio is None:
                        continue

                    if len(self._buffer) == 0:
                        self._buffer_start_sample = self._total_samples
                    self._keep_audio(new_audio)
                    self._buffer = np.concatenate([self._buffer, new_audio])
                    self._new_frames += len(new_audio)
                    self._process_buffer()

            self._flush_remaining_audio()
            self._reset_buffer()
            logger.info("Recording stopped")
        except Exception as exc:
            self._recording = False
            self._paused = False
            logger.exception("Error in transcription loop: %s", exc)
            self._set_status("idle")
            if self.on_error:
                self.on_error(exc)
