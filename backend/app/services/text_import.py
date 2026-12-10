"""Source-independent pieces of the prototype Bible text importers (Bolls, AO Lab helloao).

Each importer only fetches and parses its source into ``{book_code: {chapter: {verse: text}}}``;
everything here is shared: canonical book codes, text cleanup, the Telugu-script guard, the
whole-book save (one transaction per book via ``catalog_import.upsert_book_text``), the
``verses.source`` edition purge, and a retrying JSON-over-HTTP client.
"""

import html
import logging
import re
import time
import unicodedata
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field

import httpx
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session, sessionmaker

from app.models import Chapter, Verse
from app.services.catalog_import import ImportStats, upsert_book_text, upsert_books

logger = logging.getLogger("speaklord.text_import")

USER_AGENT = "speak-lord-importer/0.1 (+prototype text import)"

# The 66-book Protestant canon in order; index + 1 == books.position (USFM codes).
CANONICAL_BOOK_CODES: tuple[str, ...] = (
    "GEN", "EXO", "LEV", "NUM", "DEU", "JOS", "JDG", "RUT", "1SA", "2SA", "1KI", "2KI", "1CH", "2CH",
    "EZR", "NEH", "EST", "JOB", "PSA", "PRO", "ECC", "SNG", "ISA", "JER", "LAM", "EZK", "DAN", "HOS",
    "JOL", "AMO", "OBA", "JON", "MIC", "NAM", "HAB", "ZEP", "HAG", "ZEC", "MAL",
    "MAT", "MRK", "LUK", "JHN", "ACT", "ROM", "1CO", "2CO", "GAL", "EPH", "PHP", "COL", "1TH", "2TH",
    "1TI", "2TI", "TIT", "PHM", "HEB", "JAS", "1PE", "2PE", "1JN", "2JN", "3JN", "JUD", "REV",
)  # fmt: skip
CANONICAL_BOOKS = frozenset(CANONICAL_BOOK_CODES)

EDITION_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
TELUGU_RE = re.compile(r"[ఀ-౿]")
MIN_TELUGU_SHARE = 0.6

Grouped = dict[str, dict[int, dict[int, str]]]  # {book_code: {chapter: {verse: text}}}


class TextImportError(Exception):
    """Configuration or data problem with a clear, user-facing message."""


def canonical_code(code: str) -> str:
    upper = code.upper()
    if upper not in CANONICAL_BOOKS:
        raise TextImportError(f"Unknown book code {code!r}; use GEN..REV (e.g. PSA, JHN, 1CO)")
    return upper


# --- Text cleanup ------------------------------------------------------------------------------
# Footnote/cross-reference markers and Strong's numbers are dropped *with* their content; formatting
# tags (<b>, <i>, <span>...) are removed but their text kept; line breaks become spaces.
_DROP_WITH_CONTENT = re.compile(r"<(sup|S|note|fn|f|x)\b[^>]*>.*?</\1\s*>", re.IGNORECASE | re.DOTALL)
_BREAKS = re.compile(r"<br\s*/?>|</?(p|div)\b[^>]*>", re.IGNORECASE)
_TAGS = re.compile(r"<[^>]*>")
_MARKERS = re.compile(r"[①-⓿]")  # circled footnote letters/numbers (ⓐ, ①) left outside tags
_SPACE_BEFORE_PUNCT = re.compile(r"\s+([,.;:!?।॥])")


def clean_verse_text(raw: str) -> str:
    """Source text (possibly with HTML) -> plain Unicode text. Zero-width (non-)joiners, which shape
    Telugu conjuncts, are kept: they aren't whitespace, and NFC composition doesn't touch them."""
    text = _DROP_WITH_CONTENT.sub(" ", raw)
    text = _BREAKS.sub(" ", text)
    text = _TAGS.sub("", text)
    text = html.unescape(text)
    text = _MARKERS.sub("", text)
    text = unicodedata.normalize("NFC", text)
    text = " ".join(text.split())
    return _SPACE_BEFORE_PUNCT.sub(r"\1", text)


def telugu_share(texts: Iterable[str]) -> float:
    r"""Fraction of letters, vowel signs and digits that are Telugu (guards against importing the
    wrong text). Marks count on both sides: Telugu vowel signs aren't ``\w`` in Python's regex."""
    letters = telugu = 0
    for text in texts:
        for ch in text:
            if unicodedata.category(ch)[0] in "LMN":
                letters += 1
                if "ఀ" <= ch <= "౿":
                    telugu += 1
    return telugu / letters if letters else 0.0


# --- HTTP --------------------------------------------------------------------------------------
class JsonClient:
    """GET JSON with retries on network errors / 5xx. 404 and bad JSON raise TextImportError."""

    source = "source"
    error = TextImportError

    def __init__(
        self,
        client: httpx.Client | None = None,
        *,
        sleep: Callable[[float], None] = time.sleep,
        read_timeout: float = 120.0,
    ):
        self._client = client or httpx.Client(
            timeout=httpx.Timeout(30.0, read=read_timeout),
            follow_redirects=True,
            headers={"User-Agent": USER_AGENT},
        )
        self._sleep = sleep

    def close(self) -> None:
        self._client.close()

    def _get_json(self, url: str, *, attempts: int = 3) -> object:
        for attempt in range(1, attempts + 1):
            try:
                resp = self._client.get(url)
                if resp.status_code == 404:
                    raise self.error(f"Not found on {self.source}: {url}")
                resp.raise_for_status()
                return resp.json()
            except (httpx.TransportError, httpx.HTTPStatusError) as exc:
                retryable = isinstance(exc, httpx.TransportError) or exc.response.status_code >= 500
                if not retryable or attempt == attempts:
                    raise self.error(f"{self.source} request failed ({url}): {exc}") from exc
                logger.warning("%s request failed (%s), retrying: %s", self.source, url, exc)
                self._sleep(2**attempt)
            except ValueError as exc:  # invalid JSON
                raise self.error(f"{self.source} returned invalid JSON for {url}") from exc
        raise AssertionError("unreachable")


# --- Saving ------------------------------------------------------------------------------------
@dataclass
class ImportReport:
    translation: str
    edition: str
    stats: ImportStats = field(default_factory=ImportStats)
    books_seen: set[str] = field(default_factory=set)
    ignored_books: int = 0  # books outside the 66-book canon (e.g. deuterocanon)
    telugu_share: float = 0.0
    dry_run: bool = False


def check_telugu(grouped: Grouped, report: ImportReport) -> None:
    sample = [t for chapters in grouped.values() for verses in chapters.values() for t in verses.values()]
    report.telugu_share = telugu_share(sample[:5000])
    if report.telugu_share < MIN_TELUGU_SHARE:
        raise TextImportError(
            f"{report.translation} doesn't look like Telugu ({report.telugu_share:.0%} Telugu letters); nothing written"
        )


def import_records(
    session_factory: sessionmaker[Session],
    grouped: Grouped,
    report: ImportReport,
    book_rows: list[dict],
    *,
    on_progress: Callable[[str], None] | None = None,
) -> ImportReport:
    """Validate, then save one transaction per book (a failure keeps earlier books; re-run resumes)."""
    check_telugu(grouped, report)
    if report.dry_run:
        for code, chapters in grouped.items():
            report.books_seen.add(code)
            report.stats.chapters += len(chapters)
            report.stats.verses_inserted += sum(len(v) for v in chapters.values())
        return report
    with session_factory() as db:
        upsert_books(db, book_rows)  # canonical metadata, idempotent; makes an empty database usable
        db.commit()
    for code in CANONICAL_BOOK_CODES:
        if code in grouped:
            save_book(session_factory, code, grouped[code], report, on_progress=on_progress)
    return report


def save_book(
    session_factory: sessionmaker[Session],
    code: str,
    chapters: dict[int, dict[int, str]],
    report: ImportReport,
    *,
    on_progress: Callable[[str], None] | None = None,
) -> None:
    with session_factory() as db:
        before = (report.stats.verses_inserted, report.stats.verses_updated)
        upsert_book_text(db, code, chapters, report.stats, source=report.edition)
        db.commit()
    report.books_seen.add(code)
    (on_progress or logger.info)(
        f"{code}: {len(chapters)} chapter(s), +{report.stats.verses_inserted - before[0]} new, "
        f"{report.stats.verses_updated - before[1]} updated"
    )


def purge_edition(db: Session, edition: str) -> tuple[int, int]:
    """Delete every verse tagged ``edition``; drop chapters left empty and fix verse counts.
    Audio rows are keyed by reference, not by verse id: re-imported text regenerates via text_hash."""
    chapter_ids = list(db.scalars(select(Verse.chapter_id).where(Verse.source == edition).distinct()))
    deleted = db.execute(delete(Verse).where(Verse.source == edition)).rowcount or 0
    emptied = 0
    for chapter_id in chapter_ids:
        remaining = db.scalar(select(func.count()).select_from(Verse).where(Verse.chapter_id == chapter_id)) or 0
        if remaining:
            db.execute(update(Chapter).where(Chapter.id == chapter_id).values(verse_count=remaining))
        else:
            db.execute(delete(Chapter).where(Chapter.id == chapter_id))
            emptied += 1
    return deleted, emptied


def run_purge(session_factory: sessionmaker[Session], edition: str) -> str:
    with session_factory() as db:
        deleted, emptied = purge_edition(db, edition)
        db.commit()
    return f"Purged {deleted} verse(s) tagged '{edition}'; removed {emptied} empty chapter(s)."


def format_report(report: ImportReport) -> str:
    s = report.stats
    lines = [
        f"\nTranslation {report.translation} -> edition '{report.edition}' ({report.telugu_share:.0%} Telugu letters)",
        f"  books    : {len(report.books_seen)}",
        f"  chapters : {s.chapters}",
    ]
    if report.dry_run:
        lines.append(f"  verses   : {s.verses_inserted} (would write)")
    else:
        lines.append(
            f"  verses   : +{s.verses_inserted} new, {s.verses_updated} updated, {s.verses_unchanged} unchanged"
        )
    if s.skipped or report.ignored_books:
        lines.append(
            f"  skipped  : {s.skipped} verse(s) outside canonical chapters/empty, "
            f"{report.ignored_books} outside the 66-book canon"
        )
    return "\n".join(lines)


def utf8_safe_console() -> None:
    """Telugu output on a Windows console (cp1252) would raise; replace unencodable characters."""
    import sys

    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
