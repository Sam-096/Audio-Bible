"""Import Telugu Bible text from the free Bolls Bible API (bolls.life) for PROTOTYPING. Idempotent.

Every verse written is tagged with --edition-tag (default "prototype-bolls", column verses.source),
so the prototype text can be counted, overwritten or purged when the licensed BSI text arrives.

Usage (inside the stack, from infra/):
    docker compose run --rm migrate python scripts/import_bolls_telugu.py --list
    docker compose run --rm migrate python scripts/import_bolls_telugu.py --translation <CODE> --dry-run
    docker compose run --rm migrate python scripts/import_bolls_telugu.py --translation <CODE>
    docker compose run --rm migrate python scripts/import_bolls_telugu.py --translation <CODE> \
        --mode chapter --book PSA --chapter 23
    docker compose run --rm migrate python scripts/import_bolls_telugu.py --purge-edition prototype-bolls

Exit codes: 0 ok, 1 Bolls/data problem (message explains), 2 bad arguments.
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
from app.services.bolls_import import (  # noqa: E402
    DEFAULT_EDITION,
    EDITION_RE,
    BollsClient,
    BollsError,
    ImportReport,
    book_number_for,
    chapter_records,
    group_records,
    import_records,
    is_telugu,
    resolve_translation,
)
from app.services.text_import import TextImportError, format_report, run_purge, utf8_safe_console  # noqa: E402

BOOKS_JSON = Path(__file__).resolve().parent / "data" / "books.json"
logger = logging.getLogger("import_bolls")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--translation", help="Bolls translation code (see --list). Auto-picked if exactly one is Telugu")
    p.add_argument("--mode", choices=("bulk", "chapter"), default="bulk", help="bulk (default): whole Bible")
    p.add_argument("--book", help="Book code, e.g. PSA (required for --mode chapter; filters bulk mode)")
    p.add_argument("--chapter", type=int, help="Chapter number (--mode chapter)")
    p.add_argument("--edition-tag", default=DEFAULT_EDITION, help=f"Tag stored on verses (default {DEFAULT_EDITION})")
    p.add_argument("--dry-run", action="store_true", help="Download and parse, report counts, write nothing")
    p.add_argument("--list", action="store_true", help="List Bolls translations (Telugu first) and exit")
    p.add_argument("--purge-edition", metavar="TAG", help="Delete all verses tagged TAG (no download) and exit")
    args = p.parse_args(argv)
    if not EDITION_RE.match(args.edition_tag):
        p.error("--edition-tag: lowercase letters, digits, '.', '_' or '-', max 64 chars")
    if args.mode == "chapter" and (not args.book or not args.chapter):
        p.error("--mode chapter needs --book and --chapter")
    if args.chapter is not None and args.chapter < 1:
        p.error("--chapter must be >= 1")
    if args.book:
        try:
            book_number_for(args.book)
        except BollsError as exc:
            p.error(str(exc))
    return args


def main(argv: list[str] | None = None, *, client: BollsClient | None = None) -> int:
    args = parse_args(argv)
    utf8_safe_console()
    configure_logging(get_settings().log_level)
    session_factory = get_session_factory()

    if args.purge_edition:
        print(run_purge(session_factory, args.purge_edition))
        return 0

    bolls = client or BollsClient()
    try:
        available = bolls.translations()
        if args.list:
            for t in sorted(available, key=lambda t: (not is_telugu(t), t.language, t.code)):
                print(f"{'*' if is_telugu(t) else ' '} {t}")
            if not any(map(is_telugu, available)):
                print("\nNo Telugu translation is currently listed on Bolls.")
            return 0
        translation = resolve_translation(available, args.translation)
        report = ImportReport(translation=translation.code, edition=args.edition_tag, dry_run=args.dry_run)
        if args.mode == "chapter":
            number = book_number_for(args.book)
            records = chapter_records(
                translation.code, number, args.chapter, bolls.chapter(translation.code, number, args.chapter)
            )
        else:
            print(f"Downloading {translation} ...")
            records = bolls.bulk(translation.code)
            if args.book:
                number = book_number_for(args.book)
                records = [r for r in records if int(r.get("book", 0)) == number]
        grouped, report.ignored_books = group_records(records)
        if not grouped:
            raise BollsError(f"No canonical verses in {translation.code} for this selection")
        book_rows = json.loads(BOOKS_JSON.read_text(encoding="utf-8"))
        import_records(session_factory, grouped, report, book_rows, on_progress=print)
    except TextImportError as exc:  # BollsError included
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    finally:
        if client is None:
            bolls.close()

    print(format_report(report))
    return 0


if __name__ == "__main__":
    sys.exit(main())
