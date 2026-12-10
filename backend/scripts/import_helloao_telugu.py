"""Import Telugu Bible text from the AO Lab Free Use Bible API (bible.helloao.org) for PROTOTYPING.

Keyless. Idempotent. Every verse written is tagged with --edition-tag (default "prototype-helloao",
column verses.source) so the prototype text can be counted, overwritten or purged when the
licensed BSI text arrives. Same save/purge pipeline as import_bolls_telugu.py.

Usage (inside the stack, from infra/):
    docker compose run --rm migrate python scripts/import_helloao_telugu.py --list
    docker compose run --rm migrate python scripts/import_helloao_telugu.py --mode chapter --book PSA --chapter 23
    docker compose run --rm migrate python scripts/import_helloao_telugu.py --translation tel_wp --dry-run
    docker compose run --rm migrate python scripts/import_helloao_telugu.py --translation tel_wp
    docker compose run --rm migrate python scripts/import_helloao_telugu.py --purge-edition prototype-helloao

Exit codes: 0 ok, 1 AO Lab/data problem (message explains), 2 bad arguments.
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
from app.services.helloao_import import (  # noqa: E402
    DEFAULT_EDITION,
    HelloAOClient,
    import_translation,
    resolve_translation,
    telugu_translations,
)
from app.services.text_import import (  # noqa: E402
    EDITION_RE,
    ImportReport,
    TextImportError,
    canonical_code,
    format_report,
    run_purge,
    utf8_safe_console,
)

BOOKS_JSON = Path(__file__).resolve().parent / "data" / "books.json"
logger = logging.getLogger("import_helloao")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--translation", help="AO Lab translation id, e.g. tel_wp (see --list)")
    p.add_argument("--mode", choices=("bulk", "chapter"), default="bulk", help="bulk (default): whole Bible")
    p.add_argument("--book", help="Book code, e.g. PSA (required for --mode chapter; limits bulk mode to one book)")
    p.add_argument("--chapter", type=int, help="Chapter number (--mode chapter)")
    p.add_argument("--edition-tag", default=DEFAULT_EDITION, help=f"Tag stored on verses (default {DEFAULT_EDITION})")
    p.add_argument("--dry-run", action="store_true", help="Download and parse, report counts, write nothing")
    p.add_argument("--list", action="store_true", help="List Telugu translations on AO Lab and exit")
    p.add_argument("--purge-edition", metavar="TAG", help="Delete all verses tagged TAG (no download) and exit")
    p.add_argument("--workers", type=int, default=4, help="Parallel chapter downloads in bulk mode (default 4)")
    args = p.parse_args(argv)
    if not EDITION_RE.match(args.edition_tag):
        p.error("--edition-tag: lowercase letters, digits, '.', '_' or '-', max 64 chars")
    if args.mode == "chapter" and (not args.book or not args.chapter):
        p.error("--mode chapter needs --book and --chapter")
    if args.chapter is not None and args.chapter < 1:
        p.error("--chapter must be >= 1")
    if not 1 <= args.workers <= 16:
        p.error("--workers must be 1..16")
    if args.book:
        try:
            args.book = canonical_code(args.book)
        except TextImportError as exc:
            p.error(str(exc))
    return args


def main(argv: list[str] | None = None, *, client: HelloAOClient | None = None) -> int:
    args = parse_args(argv)
    utf8_safe_console()
    configure_logging(get_settings().log_level)
    session_factory = get_session_factory()

    if args.purge_edition:
        print(run_purge(session_factory, args.purge_edition))
        return 0

    helloao = client or HelloAOClient()
    try:
        available = helloao.translations()
        telugu = telugu_translations(available)
        if args.list:
            for t in telugu:
                print(f"{t.id:<10} {t.english_name} / {t.name}\n{'':<10} {t.books} books, {t.verses} verses; "
                      f"{t.license_summary}; {t.license_url}")  # fmt: skip
            if not telugu:
                print("No Telugu translation is currently listed on AO Lab.")
            return 0
        translation, reason = resolve_translation(available, args.translation)
        print(f"Using {translation} ({reason})")
        if not translation.public_domain:
            print(f"NOTE: {translation.id} is licensed ({translation.license_summary}). Credit it wherever its text "
                  f"is shown or distributed: {translation.license_url}")  # fmt: skip
        report = ImportReport(translation=translation.id, edition=args.edition_tag, dry_run=args.dry_run)
        book_rows = json.loads(BOOKS_JSON.read_text(encoding="utf-8"))
        import_translation(
            session_factory,
            helloao,
            translation,
            report,
            book_rows,
            book=args.book,
            chapter=args.chapter if args.mode == "chapter" else None,
            workers=args.workers,
            on_progress=print,
        )
    except TextImportError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    finally:
        if client is None:
            helloao.close()

    print(format_report(report))
    return 0


if __name__ == "__main__":
    sys.exit(main())
