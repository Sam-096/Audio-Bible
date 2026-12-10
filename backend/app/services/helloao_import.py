"""Prototype Telugu text import from the AO Lab Free Use Bible API (https://bible.helloao.org, no key).

AO Lab-specific fetching and parsing only; validation, the whole-book save and the edition purge are
shared with the Bolls importer (``app.services.text_import``).

Endpoints:
    translations  /api/available_translations.json -> {"translations": [{"id", "language": "tel",
                  "name", "englishName", "license": {...}, "licenseUrl", ...}]}
    books         /api/{translation}/books.json -> {"books": [{"id": "PSA", "order": 19,
                  "numberOfChapters": 150, ...}]}   (ids are USFM codes, same as ours)
    chapter       /api/{translation}/{BOOK}/{chapter}.json -> {"chapter": {"number": 23,
                  "content": [...], "footnotes": [...]}}

Chapter ``content`` items: ``{"type": "verse", "number": n, "content": [...]}`` plus headings,
``hebrew_subtitle`` (psalm titles) and ``line_break`` items, which aren't verses. A verse's content
mixes plain strings, ``{"text": ..., "poem"?: n, "wordsOfJesus"?: true}`` runs, ``{"lineBreak": true}``
and ``{"noteId": n}`` footnote references; text runs are joined with spaces, the rest is dropped.
"""

import logging
from collections.abc import Callable, Iterable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field

from sqlalchemy.orm import Session, sessionmaker

from app.services.catalog_import import upsert_books
from app.services.text_import import (
    CANONICAL_BOOK_CODES,
    CANONICAL_BOOKS,
    Grouped,
    ImportReport,
    JsonClient,
    TextImportError,
    canonical_code,
    check_telugu,
    clean_verse_text,
    save_book,
)

logger = logging.getLogger("speaklord.helloao")

HELLOAO_BASE = "https://bible.helloao.org"
TRANSLATIONS_URL = f"{HELLOAO_BASE}/api/available_translations.json"
DEFAULT_EDITION = "prototype-helloao"
TELUGU = "tel"  # ISO 639-3, as AO Lab tags languages


class HelloAOError(TextImportError):
    """AO Lab configuration or data problem with a clear, user-facing message."""


@dataclass(frozen=True)
class Translation:
    id: str
    name: str
    english_name: str
    language: str
    license: dict = field(default_factory=dict, compare=False, hash=False)
    license_url: str = ""
    books: int = 0
    verses: int = 0

    @property
    def public_domain(self) -> bool:
        return bool(self.license.get("publicDomain"))

    @property
    def license_summary(self) -> str:
        if self.public_domain:
            return "public domain"
        parts = []
        if self.license.get("attribution") == "required":
            parts.append("attribution required")
        if self.license.get("copyleft"):
            parts.append("share-alike")
        if self.license.get("commercialUse") == "allowed":
            parts.append("commercial use allowed")
        return ", ".join(parts) or "see license"

    def __str__(self) -> str:
        return f"{self.id} ({self.english_name} / {self.name}; {self.license_summary})"


class HelloAOClient(JsonClient):
    source = "AO Lab (bible.helloao.org)"
    error = HelloAOError

    def translations(self) -> list[Translation]:
        data = self._get_json(TRANSLATIONS_URL)
        rows = data.get("translations") if isinstance(data, dict) else None
        if not isinstance(rows, list):
            raise HelloAOError("Unexpected available_translations.json format")
        return [
            Translation(
                id=str(t["id"]),
                name=str(t.get("name", "")),
                english_name=str(t.get("englishName", "")),
                language=str(t.get("language", "")),
                license=t.get("license") or {},
                license_url=str(t.get("licenseUrl", "")),
                books=int(t.get("numberOfBooks") or 0),
                verses=int(t.get("totalNumberOfVerses") or 0),
            )
            for t in rows
            if t.get("id")
        ]

    def books(self, translation_id: str) -> list[dict]:
        data = self._get_json(f"{HELLOAO_BASE}/api/{translation_id}/books.json")
        rows = data.get("books") if isinstance(data, dict) else None
        if not isinstance(rows, list):
            raise HelloAOError(f"Unexpected books.json format for {translation_id}")
        return rows

    def chapter(self, translation_id: str, book: str, chapter: int) -> dict:
        data = self._get_json(f"{HELLOAO_BASE}/api/{translation_id}/{book}/{chapter}.json")
        body = data.get("chapter") if isinstance(data, dict) else None
        if not isinstance(body, dict) or not isinstance(body.get("content"), list):
            raise HelloAOError(f"Unexpected chapter format for {translation_id} {book} {chapter}")
        return body


def telugu_translations(available: Iterable[Translation]) -> list[Translation]:
    return [t for t in available if t.language == TELUGU]


def resolve_translation(available: list[Translation], requested: str | None) -> tuple[Translation, str]:
    """Pick the Telugu translation to import; returns it with the reason it was chosen."""
    telugu = telugu_translations(available)
    listing = ", ".join(map(str, telugu)) or "none"
    if requested:
        match = next((t for t in available if t.id.lower() == requested.lower()), None)
        if match is None:
            raise HelloAOError(f"No translation {requested!r} on AO Lab. Telugu translations: {listing}")
        if match.language != TELUGU:
            raise HelloAOError(f"{match} is language '{match.language}', not Telugu. Telugu: {listing}")
        return match, "requested"
    if len(telugu) == 1:
        return telugu[0], "the only Telugu translation"
    public = [t for t in telugu if t.public_domain]
    if len(public) == 1:
        return public[0], "the only public-domain Telugu translation (use --translation to pick another)"
    raise HelloAOError(f"Pass --translation <ID>. Telugu translations on AO Lab: {listing}")


# --- Parsing -----------------------------------------------------------------------------------
def verse_text(content: Iterable[object]) -> str:
    """Join a verse's text runs; drop footnote references, line breaks and anything unknown."""
    runs: list[str] = []
    for item in content:
        if isinstance(item, str):
            runs.append(item)
        elif isinstance(item, dict) and isinstance(item.get("text"), str):
            runs.append(item["text"])
        # {"noteId": n} footnote callers, {"lineBreak": true}, inline headings: not verse text
    return clean_verse_text(" ".join(runs))


def chapter_verses(chapter: dict) -> dict[int, str]:
    """AO Lab chapter body -> {verse number: clean text}. A verse split across items is rejoined."""
    parts: dict[int, list[str]] = {}
    for item in chapter.get("content", []):
        if isinstance(item, dict) and item.get("type") == "verse" and isinstance(item.get("number"), int):
            text = verse_text(item.get("content") or [])
            if text:
                parts.setdefault(item["number"], []).append(text)
    return {number: " ".join(texts) for number, texts in parts.items()}


# --- Import ------------------------------------------------------------------------------------
def fetch_book(client: HelloAOClient, translation_id: str, code: str, chapters: int, workers: int) -> dict:
    """All chapters of one book, fetched in parallel (order kept)."""
    numbers = range(1, chapters + 1)
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        bodies = list(pool.map(lambda n: client.chapter(translation_id, code, n), numbers))
    return {n: chapter_verses(body) for n, body in zip(numbers, bodies, strict=True)}


def import_translation(
    session_factory: sessionmaker[Session],
    client: HelloAOClient,
    translation: Translation,
    report: ImportReport,
    book_rows: list[dict],
    *,
    book: str | None = None,
    chapter: int | None = None,
    workers: int = 4,
    on_progress: Callable[[str], None] | None = None,
) -> ImportReport:
    """Chapter mode (book + chapter) or bulk mode (all books, or one). Each book is fetched, checked
    for Telugu script, then saved in its own transaction, so an interrupted run can just be re-run."""
    log = on_progress or logger.info
    if chapter is not None:
        if book is None:
            raise HelloAOError("--mode chapter needs --book and --chapter")
        code = canonical_code(book)
        plan: list[tuple[str, list[int]]] = [(code, [chapter])]
    else:
        listed = client.books(translation.id)
        report.ignored_books = sum(1 for b in listed if str(b.get("id", "")).upper() not in CANONICAL_BOOKS)
        counts = {str(b["id"]).upper(): int(b.get("numberOfChapters") or 0) for b in listed if b.get("id")}
        wanted = [canonical_code(book)] if book else list(CANONICAL_BOOK_CODES)
        plan = [(c, list(range(1, counts[c] + 1))) for c in wanted if counts.get(c)]
        if not plan:
            raise HelloAOError(f"{translation.id} has none of the requested books")

    if not report.dry_run:
        with session_factory() as db:
            upsert_books(db, book_rows)  # canonical metadata, idempotent; makes an empty database usable
            db.commit()

    for code, numbers in plan:
        if len(numbers) == 1:
            chapters = {numbers[0]: chapter_verses(client.chapter(translation.id, code, numbers[0]))}
        else:
            chapters = fetch_book(client, translation.id, code, len(numbers), workers)
        grouped: Grouped = {code: {n: v for n, v in chapters.items() if v}}
        if not grouped[code]:
            raise HelloAOError(f"{translation.id} {code}: no verses in the selected chapter(s)")
        check_telugu(grouped, report)
        if report.dry_run:
            report.books_seen.add(code)
            report.stats.chapters += len(grouped[code])
            report.stats.verses_inserted += sum(len(v) for v in grouped[code].values())
            log(f"{code}: {len(grouped[code])} chapter(s), {sum(len(v) for v in grouped[code].values())} verse(s)")
        else:
            save_book(session_factory, code, grouped[code], report, on_progress=log)
    return report
