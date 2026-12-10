"""Prototype Telugu text import from the free Bolls Bible API (https://bolls.life, no key).

Bolls-specific fetching and parsing only; validation, saving and purging are shared with the
other importers in ``app.services.text_import``. (As of 2026-12 Bolls lists no Telugu
translation; ``import_helloao_telugu.py`` is the working source.)

Endpoints:
    languages   https://bolls.life/static/bolls/app/views/languages.json
    bulk        https://bolls.life/static/translations/<CODE>.json
                -> [{"book": 1, "chapter": 1, "verse": 1, "text": "...", "comment"?: "..."}, ...]
    chapter     https://bolls.life/get-text/<CODE>/<BOOK_NUM>/<CHAPTER>/
                -> [{"verse": 1, "text": "..."}, ...]   (unknown code -> [], not 404)
"""

import logging
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass

from app.services.text_import import (  # re-exported: the Bolls script and tests use these names
    CANONICAL_BOOK_CODES,
    EDITION_RE,
    MIN_TELUGU_SHARE,
    TELUGU_RE,
    USER_AGENT,
    Grouped,
    ImportReport,
    JsonClient,
    TextImportError,
    canonical_code,
    clean_verse_text,
    import_records,
    purge_edition,
    telugu_share,
)

__all__ = [
    "BOLLS_BOOK_CODES",
    "DEFAULT_EDITION",
    "EDITION_RE",
    "LANGUAGES_URL",
    "MIN_TELUGU_SHARE",
    "USER_AGENT",
    "BollsClient",
    "BollsError",
    "ImportReport",
    "Translation",
    "book_code_for",
    "book_number_for",
    "chapter_records",
    "clean_verse_text",
    "group_records",
    "import_records",
    "is_telugu",
    "purge_edition",
    "resolve_translation",
    "telugu_share",
]

logger = logging.getLogger("speaklord.bolls")

BOLLS_BASE = "https://bolls.life"
LANGUAGES_URL = f"{BOLLS_BASE}/static/bolls/app/views/languages.json"
DEFAULT_EDITION = "prototype-bolls"

# Bolls numbers the Protestant canon 1..66 in canonical order (above 66: deuterocanon, not carried).
BOLLS_BOOK_CODES = CANONICAL_BOOK_CODES
_BOOK_NUMBERS = {code: i for i, code in enumerate(BOLLS_BOOK_CODES, 1)}


class BollsError(TextImportError):
    """Bolls configuration or data problem with a clear, user-facing message."""


def book_code_for(number: int) -> str:
    if not 1 <= number <= len(BOLLS_BOOK_CODES):
        raise KeyError(f"Bolls book {number} is outside the 66-book canon")
    return BOLLS_BOOK_CODES[number - 1]


def book_number_for(code: str) -> int:
    try:
        return _BOOK_NUMBERS[canonical_code(code)]
    except TextImportError as exc:
        raise BollsError(str(exc)) from None


@dataclass(frozen=True)
class Translation:
    code: str
    name: str
    language: str

    def __str__(self) -> str:
        return f"{self.code} ({self.name}; {self.language})"


class BollsClient(JsonClient):
    source = "Bolls"
    error = BollsError

    def __init__(self, client=None, **kwargs):
        super().__init__(client, read_timeout=300.0, **kwargs)  # the bulk file is ~20 MB

    def translations(self) -> list[Translation]:
        data = self._get_json(LANGUAGES_URL)
        if not isinstance(data, list):
            raise BollsError("Unexpected languages.json format")
        found = []
        for group in data:
            language = str(group.get("language", ""))
            for t in group.get("translations", []):
                if t.get("short_name") and not t.get("ablated"):
                    found.append(Translation(t["short_name"], str(t.get("full_name", "")), language))
        return found

    def bulk(self, code: str) -> list[dict]:
        data = self._get_json(f"{BOLLS_BASE}/static/translations/{code}.json")
        if not isinstance(data, list):
            raise BollsError(f"Unexpected bulk format for {code}")
        return data

    def chapter(self, code: str, book_number: int, chapter: int) -> list[dict]:
        data = self._get_json(f"{BOLLS_BASE}/get-text/{code}/{book_number}/{chapter}/")
        if not isinstance(data, list):
            raise BollsError(f"Unexpected chapter format for {code} {book_number}/{chapter}")
        return data


def is_telugu(t: Translation) -> bool:
    label = f"{t.language} {t.name}"
    return "telugu" in label.lower() or bool(TELUGU_RE.search(label))


def resolve_translation(available: list[Translation], requested: str | None) -> Translation:
    """Pick the Telugu translation to import, or explain clearly why we can't."""
    telugu = [t for t in available if is_telugu(t)]
    listing = ", ".join(map(str, telugu)) or "none (Bolls currently lists no Telugu translation; see --list)"
    if requested is None:
        if len(telugu) == 1:
            return telugu[0]
        raise BollsError(f"Pass --translation <CODE>. Telugu translations on Bolls: {listing}")
    match = next((t for t in available if t.code.lower() == requested.lower()), None)
    if match is None:
        # Not advertised; the data itself is checked for Telugu script before anything is written.
        logger.warning("%s isn't listed in Bolls languages.json (Telugu listed: %s)", requested, listing)
        return Translation(requested.upper(), "unlisted", "unknown")
    if not is_telugu(match):
        raise BollsError(f"{match} is not a Telugu translation. Telugu translations on Bolls: {listing}")
    return match


def group_records(records: Iterable[dict]) -> tuple[Grouped, int]:
    """Bolls rows -> {book_code: {chapter: {verse: clean text}}}; also returns ignored row count."""
    books: Grouped = defaultdict(lambda: defaultdict(dict))
    ignored = 0
    for row in records:
        try:
            code = book_code_for(int(row["book"]))
        except KeyError:
            ignored += 1
            continue
        books[code][int(row["chapter"])][int(row["verse"])] = clean_verse_text(str(row.get("text", "")))
    return books, ignored


def chapter_records(code: str, book_number: int, chapter: int, rows: list[dict]) -> list[dict]:
    if not rows:
        raise BollsError(
            f"Bolls returned no verses for {code} book {book_number} chapter {chapter} "
            "(unknown translation code, or the chapter doesn't exist)"
        )
    return [{"book": book_number, "chapter": chapter, "verse": r["verse"], "text": r.get("text", "")} for r in rows]
