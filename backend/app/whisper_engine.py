import logging
import threading

import numpy as np
import torch
from faster_whisper import WhisperModel

from .config import WhisperConfig

logger = logging.getLogger(__name__)

SUPPORTED_LANGUAGES: list[dict[str, str]] = [
    {"code": "auto", "label": "Auto-detect"},
    {"code": "id", "label": "Indonesian"},
    {"code": "en", "label": "English"},
    {"code": "ja", "label": "Japanese"},
    {"code": "ko", "label": "Korean"},
    {"code": "zh", "label": "Chinese"},
    {"code": "es", "label": "Spanish"},
    {"code": "fr", "label": "French"},
    {"code": "de", "label": "German"},
    {"code": "ar", "label": "Arabic"},
    {"code": "ms", "label": "Malay"},
]

VALID_LANGUAGE_CODES = {lang["code"] for lang in SUPPORTED_LANGUAGES}


class WhisperEngine:
    """Wraps Faster-Whisper model loading, live language switching, and inference."""

    def __init__(self, config: WhisperConfig | None = None) -> None:
        self.config = config or WhisperConfig()
        self._model: WhisperModel | None = None
        self._lock = threading.Lock()

    @property
    def is_loaded(self) -> bool:
        return self._model is not None

    @property
    def language(self) -> str:
        return self.config.language or "auto"

    def set_language(self, language: str | None) -> str:
        """Update transcription language live ('auto' or None enables auto-detect)."""
        normalized = None if language in (None, "", "auto") else language.strip().lower()
        with self._lock:
            self.config.language = normalized
        logger.info("Whisper language set to: %s", normalized or "auto")
        return normalized or "auto"

    def _resolve_device(self) -> str:
        if self.config.device != "auto":
            return self.config.device
        return "cuda" if torch.cuda.is_available() else "cpu"

    def load(self) -> None:
        """Load the Whisper model into memory if not already loaded."""
        with self._lock:
            if self._model is not None:
                return

            device = self._resolve_device()
            logger.info(
                "Loading Faster-Whisper model '%s' on %s (compute_type=%s)",
                self.config.model_size,
                device,
                self.config.compute_type,
            )
            self._model = WhisperModel(
                self.config.model_size,
                device=device,
                compute_type=self.config.compute_type,
                download_root=str(self.config.model_dir),
            )
            logger.info("Whisper model ready")

    def _run(self, audio: np.ndarray, prev_text: str, word_timestamps: bool) -> tuple[list, str | None]:
        if self._model is None:
            self.load()

        assert self._model is not None
        language = self.config.language

        segments, info = self._model.transcribe(
            audio,
            language=language,
            vad_filter=self.config.vad_filter,
            beam_size=self.config.beam_size,
            initial_prompt=prev_text or None,
            repetition_penalty=self.config.repetition_penalty,
            word_timestamps=word_timestamps,
        )

        segment_list = list(segments)
        detected_language = getattr(info, "language", None) or language
        return segment_list, detected_language

    def transcribe(
        self, audio: np.ndarray, prev_text: str = ""
    ) -> tuple[str, float, str | None]:
        """Transcribe float32 mono audio and return (text, last_segment_end, detected_language)."""
        segment_list, detected_language = self._run(audio, prev_text, word_timestamps=False)
        if not segment_list:
            return "", 0.0, detected_language

        text = " ".join(seg.text.strip() for seg in segment_list).strip()
        last_end = float(segment_list[-1].end)
        return text, last_end, detected_language

    def transcribe_words(
        self, audio: np.ndarray, prev_text: str = ""
    ) -> tuple[list[tuple[float, float, str]], str | None]:
        segment_list, detected_language = self._run(audio, prev_text, word_timestamps=True)
        words = [
            (float(word.start), float(word.end), word.word)
            for seg in segment_list
            for word in (seg.words or [])
        ]
        return words, detected_language
