"""Pre-generate Telugu verse audio with Sarvam TTS, once, into object storage. Idempotent.

For every verse in scope without current ``ready`` audio for voice ``sarvam-te``: Sarvam Bulbul
(te-IN) -> MP3 (ffmpeg, exact duration) -> MinIO / Supabase S3 at
``telugu-bible/{BOOK}/{CH}/{V}_sarvam-te.mp3`` -> ``audio_assets`` upserted as ``ready``.
Already-generated verses are skipped, so re-runs only pay for what's missing.

Usage (inside the stack, from infra/):
    docker compose run --rm migrate python scripts/pregenerate_sarvam_tts.py --book PSA --chapter 23 --dry-run
    docker compose run --rm migrate python scripts/pregenerate_sarvam_tts.py --book PSA --chapter 23
    docker compose run --rm migrate python scripts/pregenerate_sarvam_tts.py --limit 200
    docker compose run --rm migrate python scripts/pregenerate_sarvam_tts.py            # everything loaded

Reads SARVAM_API_KEY, SARVAM_TTS_MODEL, SARVAM_TTS_SPEAKER, SARVAM_PACE from the environment
(infra/.env via docker compose). Exit code: 0 all good, 1 some verses failed, 2 aborted/misconfigured.
"""

import argparse
import logging
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.core.config import SARVAM_VOICE_ID, get_settings  # noqa: E402
from app.core.database import get_session_factory  # noqa: E402
from app.core.logging import configure_logging  # noqa: E402
from app.services.pregeneration import PregenerationReport, pregenerate  # noqa: E402
from app.services.storage import get_storage  # noqa: E402
from app.workers.engines.registry import EngineRegistry  # noqa: E402

logger = logging.getLogger("pregenerate")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--book", help="Book code, e.g. PSA, JHN, 1CO (default: all books)")
    p.add_argument("--chapter", type=int, help="Chapter number (requires --book)")
    p.add_argument("--limit", type=int, help="Synthesise at most N verses this run (API budget)")
    p.add_argument("--dry-run", action="store_true", help="List what would be generated; no API calls, no writes")
    p.add_argument("--voice", default=SARVAM_VOICE_ID, help=f"Voice id (default {SARVAM_VOICE_ID})")
    p.add_argument("--pause", type=float, default=0.2, help="Seconds between API calls (default 0.2)")
    args = p.parse_args(argv)
    if args.chapter and not args.book:
        p.error("--chapter requires --book")
    if args.limit is not None and args.limit < 1:
        p.error("--limit must be >= 1")
    return args


def print_report(report: PregenerationReport, dry_run: bool) -> None:
    print(f"\nVoice {report.voice_id}: {report.candidates} verse(s) in scope")
    print(f"  already ready : {report.already_ready}")
    if report.busy:
        print(f"  busy elsewhere: {report.busy}")
    print(f"  {'would generate' if dry_run else 'planned'}: {len(report.planned)} verse(s), "
          f"{report.planned_characters} characters billed by Sarvam")  # fmt: skip
    if dry_run:
        for job in report.planned[:50]:
            print(f"    {job.ref}  ({len(job.speech_text)} chars)")
        if len(report.planned) > 50:
            print(f"    ... and {len(report.planned) - 50} more")
        return
    print(f"  generated     : {len(report.generated)}")
    print(f"  failed        : {len(report.failed)}")
    for ref, err in list(report.failed.items())[:20]:
        print(f"    {ref}: {err}")
    if report.aborted:
        print(f"  ABORTED: {report.aborted}")


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    settings = get_settings()
    configure_logging(settings.log_level)

    if not args.dry_run and args.voice == SARVAM_VOICE_ID and not settings.sarvam_api_key:
        print("SARVAM_API_KEY is not set (put it in infra/.env).", file=sys.stderr)
        return 2

    storage = get_storage()
    engines = EngineRegistry(settings)
    try:
        engine = None if args.dry_run else engines.for_voice(args.voice)
        if not args.dry_run:
            storage.ensure_bucket()
        report = pregenerate(
            get_session_factory(),
            settings,
            storage,
            engine,  # type: ignore[arg-type]  # unused on dry runs
            args.voice,
            book=args.book,
            chapter=args.chapter,
            limit=args.limit,
            dry_run=args.dry_run,
            pause_seconds=args.pause,
            on_progress=print,
        )
    finally:
        engines.close()

    print_report(report, args.dry_run)
    if report.aborted:
        return 2
    return 1 if report.failed else 0


if __name__ == "__main__":
    sys.exit(main())
