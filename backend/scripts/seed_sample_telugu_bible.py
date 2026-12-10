"""Seed book metadata and sample Telugu verses (Psalm 23, John 1:1-14). Idempotent.

Usage (from backend/):
    python scripts/seed_sample_telugu_bible.py                 # 66 books + sample chapters
    python scripts/seed_sample_telugu_bible.py --file my.json  # more text, same format as data/sample_verses.json
    python scripts/seed_sample_telugu_bible.py --pregenerate   # also queue TTS for every seeded verse
"""

import argparse
import json
import logging
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.core.config import get_settings  # noqa: E402
from app.core.database import get_session_factory  # noqa: E402
from app.core.logging import configure_logging  # noqa: E402
from app.services.catalog_import import ImportStats, upsert_books, upsert_verses  # noqa: E402

DATA = Path(__file__).resolve().parent / "data"
logger = logging.getLogger("seed")


def load_json(path: Path) -> dict | list:
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)


def seed(verse_files: list[Path], pregenerate: bool) -> ImportStats:
    settings = get_settings()
    stats = ImportStats()
    seeded: list[tuple[str, int]] = []
    with get_session_factory()() as db:
        upsert_books(db, load_json(DATA / "books.json"), stats)
        for path in verse_files:
            for ch in load_json(path)["chapters"]:
                verses = {int(n): t for n, t in ch["verses"].items()}
                # The bundled sample runs on every stack start: never revert text an importer tagged
                # (import_helloao_telugu.py, import_bolls_telugu.py). Files passed with --file do overwrite.
                keep = path == DATA / "sample_verses.json"
                upsert_verses(db, ch["book"], int(ch["chapter"]), verses, stats, keep_tagged=keep)
                seeded.append((ch["book"], int(ch["chapter"])))
        db.commit()

        if pregenerate:
            from app.services.audio_service import AudioService
            from app.services.job_queue import get_job_queue
            from app.services.storage import get_storage

            svc = AudioService(db, get_storage(), get_job_queue(), settings)
            for book, chapter in seeded:
                _, results = svc.chapter_audio(book, chapter, settings.tts_default_voice)
                logger.info("Audio %s %d: %s", book, chapter, {r.status for r in results})
    return stats


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--file", type=Path, action="append", default=[], help="extra verses JSON (repeatable)")
    parser.add_argument("--pregenerate", action="store_true", help="queue audio generation for seeded chapters")
    args = parser.parse_args()

    configure_logging(get_settings().log_level)
    stats = seed([DATA / "sample_verses.json", *args.file], args.pregenerate)
    logger.info(
        "Seed complete: %d books, %d chapters, %d verses inserted, %d updated, %d kept (imported edition)",
        stats.books, stats.chapters, stats.verses_inserted, stats.verses_updated, stats.verses_kept,
    )  # fmt: skip


if __name__ == "__main__":
    main()
