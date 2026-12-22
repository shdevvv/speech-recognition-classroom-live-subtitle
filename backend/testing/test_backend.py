import tempfile
import unittest
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient

from backend.app.config import AudioConfig, StorageConfig
from backend.app.server import create_app
from backend.app.storage import RecordingStorage
from backend.app.transcriber import Transcriber


class FakeWhisperEngine:
    """Lightweight stub so backend tests run fast without loading Whisper weights."""

    def __init__(self) -> None:
        self.language = "auto"
        self.is_loaded = True

    def load(self) -> None:
        self.is_loaded = True

    def set_language(self, language: str | None) -> str:
        self.language = "auto" if language in (None, "", "auto") else language.lower()
        return self.language

    def transcribe(
        self, audio: np.ndarray, prev_text: str = ""
    ) -> tuple[str, float, str | None]:
        duration = len(audio) / 16000.0
        return "halo selamat pagi", max(0.0, duration - 1.0), "id"

    def transcribe_words(
        self, audio: np.ndarray, prev_text: str = ""
    ) -> tuple[list[tuple[float, float, str]], str | None]:
        text, last_end, language = self.transcribe(audio, prev_text)
        return [(0.0, last_end, f" {text}")], language


class BackendTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.storage_cfg = StorageConfig(data_dir=Path(self.tmpdir.name))
        self.storage = RecordingStorage(self.storage_cfg)
        self.engine = FakeWhisperEngine()
        self.app = create_app(
            engine=self.engine,  # type: ignore[arg-type]
            storage=self.storage,
            load_model_on_startup=False,
        )
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        self.client.close()
        self.tmpdir.cleanup()

    def _seed_draft(self, text_segments: list[dict], with_audio: bool = True) -> None:
        transcriber: Transcriber = self.app.state.transcriber
        transcriber._segments = [dict(s) for s in text_segments]
        if with_audio:
            fake_audio = np.zeros(16000 * 2, dtype=np.float32)  # 2 seconds
            transcriber._keep_audio(fake_audio)
        transcriber._status = "draft"

    def test_health_and_config_endpoints(self) -> None:
        res = self.client.get("/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["status"], "online")

        res = self.client.get("/whisper/languages")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["current"], "auto")

        res = self.client.post("/whisper/language", json={"language": "id"})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["language"], "id")

        res = self.client.post(
            "/audio/config",
            json={"capture_mode": "mixed", "mic_device": 1, "loopback_device": 4},
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(
            res.json(),
            {"capture_mode": "mixed", "mic_device": 1, "loopback_device": 4},
        )

        # Verify persisted language & audio_config survive a server restart
        restarted_app = create_app(
            engine=FakeWhisperEngine(),  # type: ignore[arg-type]
            storage=self.storage,
            load_model_on_startup=False,
        )
        with TestClient(restarted_app) as restarted_client:
            state = restarted_client.get("/session/state").json()
            self.assertEqual(state["language"], "id")
            self.assertEqual(
                state["audio_config"],
                {"capture_mode": "mixed", "mic_device": 1, "loopback_device": 4},
            )

    def test_websocket_initial_snapshot(self) -> None:
        self._seed_draft(
            [{"id": 1, "start_sec": 0.0, "end_sec": 2.0, "text": "Testing overlay"}]
        )
        with self.client.websocket_connect("/ws/transcribe") as ws:
            msg1 = ws.receive_json()
            msg2 = ws.receive_json()
            self.assertEqual(msg1, {"type": "session_state", "status": "draft"})
            self.assertEqual(msg2["type"], "transcript_update")
            self.assertEqual(msg2["segments"][0]["text"], "Testing overlay")

    def test_save_modes_search_edit_and_delete_audio(self) -> None:
        # 1. Create folder
        folder_res = self.client.post("/folders", json={"name": "Algorithms"})
        self.assertEqual(folder_res.status_code, 200)
        folder_id = folder_res.json()["id"]

        # Duplicate folder should return 409
        dup_res = self.client.post("/folders", json={"name": "Algorithms"})
        self.assertEqual(dup_res.status_code, 409)

        # 2. Save Both (Audio + Transcript)
        self._seed_draft(
            [
                {"id": 1, "start_sec": 0.0, "end_sec": 1.2, "text": "Today we study dijkstra algorithm"},
                {"id": 2, "start_sec": 1.2, "end_sec": 2.0, "text": "Shortest path in weighted graphs"},
            ],
            with_audio=True,
        )
        save_res = self.client.post(
            "/recordings/save",
            json={
                "title": "Week 3 Lecture",
                "save_audio": True,
                "save_transcript": True,
                "folder_id": folder_id,
                "tags": ["CS101", "Graphs"],
                "is_favorite": True,
            },
        )
        self.assertEqual(save_res.status_code, 200)
        rec = save_res.json()
        rec_id = rec["id"]
        self.assertTrue(rec["has_audio"])
        self.assertTrue(rec["has_transcript"])
        self.assertGreater(rec["audio_size_bytes"], 0)
        self.assertEqual(len(rec["segments"]), 2)
        self.assertEqual(rec["tags"], ["CS101", "Graphs"])

        # Draft should be cleared after save
        state = self.client.get("/session/state").json()
        self.assertEqual(state["status"], "idle")
        self.assertEqual(state["segments"], [])

        # 3. Audio playback endpoint with Range header
        audio_res = self.client.get(
            f"/recordings/{rec_id}/audio", headers={"Range": "bytes=0-1023"}
        )
        self.assertIn(audio_res.status_code, (200, 206))
        self.assertEqual(audio_res.headers["content-type"], "audio/wav")

        # 4. Save Transcript Only
        self._seed_draft(
            [{"id": 1, "start_sec": 0.0, "end_sec": 1.5, "text": "Quick summary note without audio"}],
            with_audio=True,
        )
        tr_only = self.client.post(
            "/recordings/save",
            json={
                "title": "Transcript Only Note",
                "save_audio": False,
                "save_transcript": True,
                "tags": ["Notes"],
            },
        ).json()
        self.assertFalse(tr_only["has_audio"])
        self.assertTrue(tr_only["has_transcript"])
        self.assertEqual(tr_only["audio_size_bytes"], 0)

        # 5. Full-text search (FTS5) with highlighted snippet + jump timestamp
        search_res = self.client.get("/recordings", params={"q": "dijkstra"})
        self.assertEqual(search_res.status_code, 200)
        found = search_res.json()["recordings"]
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]["id"], rec_id)
        self.assertIn("<mark>dijkstra</mark>", found[0]["matches"][0]["snippet"].lower())
        self.assertEqual(found[0]["matches"][0]["start_sec"], 0.0)

        # 6. Filters: has_audio=false, favorite=true, tag, folder_id
        self.assertEqual(
            len(self.client.get("/recordings", params={"has_audio": "false"}).json()["recordings"]),
            1,
        )
        self.assertEqual(
            len(self.client.get("/recordings", params={"favorite": "true", "folder_id": folder_id, "tag": "Graphs"}).json()["recordings"]),
            1,
        )

        # 7. Manual transcript editing + verify FTS5 re-indexed
        edit_res = self.client.put(
            f"/recordings/{rec_id}/segments",
            json={
                "segments": [
                    {"start_sec": 0.0, "end_sec": 1.2, "text": "Today we study Bellman-Ford algorithm"},
                    {"start_sec": 1.2, "end_sec": 2.0, "text": "Shortest path with negative edges"},
                ]
            },
        )
        self.assertEqual(edit_res.status_code, 200)
        self.assertEqual(
            len(self.client.get("/recordings", params={"q": "dijkstra"}).json()["recordings"]),
            0,
        )
        self.assertEqual(
            len(self.client.get("/recordings", params={"q": "Bellman"}).json()["recordings"]),
            1,
        )

        # 8. Storage summary + "Delete audio, keep transcript"
        summary_before = self.client.get("/storage/summary").json()
        self.assertEqual(summary_before["total_recordings"], 2)
        self.assertEqual(summary_before["recordings_with_audio"], 1)
        self.assertGreater(summary_before["total_audio_bytes"], 0)

        del_audio_res = self.client.delete(f"/recordings/{rec_id}/audio")
        self.assertEqual(del_audio_res.status_code, 200)
        after = del_audio_res.json()
        self.assertFalse(after["has_audio"])
        self.assertEqual(after["audio_size_bytes"], 0)
        self.assertTrue(after["has_transcript"])
        self.assertEqual(len(after["segments"]), 2)

        # Audio file should now return 404
        self.assertEqual(self.client.get(f"/recordings/{rec_id}/audio").status_code, 404)

        summary_after = self.client.get("/storage/summary").json()
        self.assertEqual(summary_after["recordings_with_audio"], 0)
        self.assertEqual(summary_after["total_audio_bytes"], 0)

    def test_transcriber_buffer_timestamps(self) -> None:
        events: list[dict] = []
        tr = Transcriber(
            engine=self.engine,  # type: ignore[arg-type]
            on_event=events.append,
            audio_config=AudioConfig(step_seconds=0.1, min_seconds=0.5, pause_seconds=0.8),
        )
        chunk = np.ones(16000, dtype=np.float32) * 0.1  # 1 second
        tr._buffer_start_sample = 0
        tr._keep_audio(chunk)
        tr._buffer = np.concatenate([tr._buffer, chunk])
        tr._new_frames += len(chunk)
        tr._process_buffer()

        transcript_events = [e for e in events if e["type"] == "transcript_update"]
        self.assertEqual(len(transcript_events), 1)
        self.assertEqual(len(transcript_events[0]["segments"]), 1)
        seg = transcript_events[0]["segments"][0]
        self.assertEqual(seg["text"], "halo selamat pagi")
        self.assertEqual(seg["start_sec"], 0.0)
        self.assertEqual(seg["end_sec"], 1.0)

    def test_forced_final_keeps_unsettled_tail(self) -> None:
        class WordEngine(FakeWhisperEngine):
            def transcribe_words(self, audio, prev_text=""):
                return [(0.0, 2.0, " satu"), (2.0, 4.5, " dua"), (4.5, 5.9, " ti")], "id"

        events: list[dict] = []
        tr = Transcriber(
            engine=WordEngine(),
            on_event=events.append,
            audio_config=AudioConfig(step_seconds=0.1, min_seconds=0.5, max_seconds=5.0),
        )
        audio = np.ones(16000 * 6, dtype=np.float32) * 0.1
        tr._keep_audio(audio)
        tr._buffer = audio
        tr._new_frames = len(audio)
        tr._process_buffer()

        self.assertEqual(tr._segments[0]["text"], "satu dua")
        self.assertEqual(tr._segments[0]["end_sec"], 4.5)
        self.assertEqual(tr._interim_text, "ti")
        self.assertEqual(tr._buffer_start_sample, 16000 * 4.5)
        self.assertEqual(len(tr._buffer), int(16000 * 1.5))

    def test_wer_and_cer_scoring(self) -> None:
        from backend.testing.evaluate_asr import normalize, score

        self.assertEqual(normalize("Selamat  pagi, Semua!"), "selamat pagi semua")

        result = score("selamat pagi semua mahasiswa", "Selamat pagi semuanya, mahasiswa baru")
        self.assertEqual(result["reference_words"], 4)
        self.assertEqual(result["substitutions"], 1)
        self.assertEqual(result["deletions"], 0)
        self.assertEqual(result["insertions"], 1)
        self.assertEqual(result["wer"], 0.5)
        self.assertEqual(result["reference_chars"], 28)
        self.assertEqual(result["char_errors"], 8)


if __name__ == "__main__":
    unittest.main()
