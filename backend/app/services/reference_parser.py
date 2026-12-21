"""Deterministic Bible-reference parser for short spoken requests (Telugu and English).

Turns an STT transcript such as

    "యోహాను సువార్త మూడవ అధ్యాయం పదహారవ వచనం"   -> ("JHN", 3, 16)
    "కీర్తనలు 23"                                  -> ("PSA", 23, None)
    "మొదటి కొరింథీయులకు 13 4"                       -> ("1CO", 13, 4)
    "play Psalm twenty three verse one"            -> ("PSA", 23, 1)
    "John 3:16"                                    -> ("JHN", 3, 16)

into ``(book_code, chapter, verse)`` with no LLM: a curated alias table, a Telugu/English number
lexicon generated from the TTS normaliser (so cardinals and ordinals stay consistent with what we
speak), and tolerant token matching for inflections (``కీర్తనలలో``) and small STT spelling slips.
"""

import difflib
import re
import unicodedata
from dataclasses import dataclass
from datetime import date
from functools import lru_cache

from app.services.passages import find_passage
from app.services.telugu_normalizer import number_to_telugu, ordinal_to_telugu

MAX_NUMBER = 176  # longest chapter (Psalm 119) has 176 verses; 150 Psalms

# --- book aliases ---------------------------------------------------------------------------
# code -> names a speaker (or STT) might produce. Official Telugu (BSI Old Version) and English
# names come from the catalogue; these add short/colloquial forms. Numbered books list the
# unnumbered stem; number prefixes ("1", "మొదటి", "first", ...) are added automatically.
_EXTRA_ALIASES: dict[str, list[str]] = {
    "GEN": ["ఆదికాండం", "ఆదికాండ", "genesis", "gen"],
    "EXO": ["నిర్గమకాండం", "నిర్గమ", "exodus"],
    "LEV": ["లేవీయకాండం", "లేవీయ", "leviticus"],
    "NUM": ["సంఖ్యాకాండం", "సంఖ్యా", "numbers"],
    "DEU": ["ద్వితీయోపదేశకాండం", "ద్వితీయోపదేశ", "deuteronomy"],
    "JOS": ["యెహోషువా", "joshua"],
    "JDG": ["న్యాయాధిపతుల", "judges"],
    "RUT": ["రూత్", "ruth"],
    "1SA": ["సమూయేలు", "samuel"],
    "2SA": ["సమూయేలు", "samuel"],
    "1KI": ["రాజులు", "రాజుల", "kings"],
    "2KI": ["రాజులు", "రాజుల", "kings"],
    "1CH": ["దినవృత్తాంతములు", "దినవృత్తాంతాలు", "chronicles"],
    "2CH": ["దినవృత్తాంతములు", "దినవృత్తాంతాలు", "chronicles"],
    "EZR": ["ఎజ్రా", "ezra"],
    "NEH": ["నెహెమ్యా", "nehemiah"],
    "EST": ["ఎస్తేరు", "ఎస్తేర్", "esther"],
    "JOB": ["యోబు", "job"],
    "PSA": ["కీర్తనలు", "కీర్తనల", "కీర్తన", "కీర్తనల గ్రంథం", "psalms", "psalm", "psalter"],
    "PRO": ["సామెతలు", "సామెతల", "proverbs", "proverb"],
    "ECC": ["ప్రసంగి", "ప్రసంగీ", "ecclesiastes"],
    "SNG": ["పరమగీతం", "పరమ గీతము", "పరమ గీతం", "song of songs", "song of solomon", "songs"],
    "ISA": ["యెషయా", "isaiah"],
    "JER": ["యిర్మీయా", "యిర్మియా", "jeremiah"],
    "LAM": ["విలాపవాక్యాలు", "విలాప వాక్యములు", "lamentations"],
    "EZK": ["యెహెజ్కేలు", "ezekiel"],
    "DAN": ["దానియేలు", "దానియేల్", "daniel"],
    "HOS": ["హోషేయ", "hosea"],
    "JOL": ["యోవేలు", "joel"],
    "AMO": ["ఆమోసు", "ఆమోస్", "amos"],
    "OBA": ["ఓబద్యా", "obadiah"],
    "JON": ["యోనా", "jonah"],
    "MIC": ["మీకా", "micah"],
    "NAM": ["నహూము", "nahum"],
    "HAB": ["హబక్కూకు", "habakkuk"],
    "ZEP": ["జెఫన్యా", "zephaniah"],
    "HAG": ["హగ్గయి", "haggai"],
    "ZEC": ["జెకర్యా", "zechariah"],
    "MAL": ["మలాకీ", "malachi"],
    "MAT": ["మత్తయి", "matthew", "mathew"],
    "MRK": ["మార్కు", "mark"],
    "LUK": ["లూకా", "luke"],
    "JHN": ["యోహాను", "john"],
    "ACT": ["అపొస్తలుల కార్యాలు", "అపొస్తలుల", "acts", "acts of the apostles"],
    "ROM": ["రోమీయులు", "రోమా", "romans"],
    "1CO": ["కొరింథీయులు", "కొరింథీ", "corinthians"],
    "2CO": ["కొరింథీయులు", "కొరింథీ", "corinthians"],
    "GAL": ["గలతీయులు", "గలతీ", "galatians"],
    "EPH": ["ఎఫెసీయులు", "ఎఫెసీ", "ephesians"],
    "PHP": ["ఫిలిప్పీయులు", "ఫిలిప్పీ", "philippians"],
    "COL": ["కొలొస్సయులు", "కొలొస్సీ", "colossians"],
    "1TH": ["థెస్సలొనీకయులు", "థెస్సలొనీక", "thessalonians"],
    "2TH": ["థెస్సలొనీకయులు", "థెస్సలొనీక", "thessalonians"],
    "1TI": ["తిమోతి", "timothy"],
    "2TI": ["తిమోతి", "timothy"],
    "TIT": ["తీతు", "titus"],
    "PHM": ["ఫిలేమోను", "philemon"],
    "HEB": ["హెబ్రీయులు", "హెబ్రీ", "hebrews"],
    "JAS": ["యాకోబు", "james"],
    "1PE": ["పేతురు", "peter"],
    "2PE": ["పేతురు", "peter"],
    "1JN": ["యోహాను", "john"],
    "2JN": ["యోహాను", "john"],
    "3JN": ["యోహాను", "john"],
    "JUD": ["యూదా", "jude"],
    "REV": ["ప్రకటన", "ప్రకటనలు", "ప్రకటన గ్రంథం", "revelation", "revelations"],
}

_NUMBER_PREFIXES: dict[int, list[str]] = {
    1: ["1", "మొదటి", "ఒకటవ", "ఒకటో", "1వ", "first", "1st", "one", "i"],
    2: ["2", "రెండవ", "రెండో", "రెండు", "2వ", "second", "2nd", "two", "ii"],
    3: ["3", "మూడవ", "మూడో", "మూడు", "3వ", "third", "3rd", "three", "iii"],
}

_CHAPTER_WORDS = {"అధ్యాయం", "అధ్యాయము", "అధ్యాయములో", "అధ్యాయంలో", "అధ్యాయాన్ని", "chapter", "ch", "chap"}
_VERSE_WORDS = {"వచనం", "వచనము", "వచనాన్ని", "వచనాలు", "వచనములు", "verse", "verses", "v", "vs"}

# Requests relative to the chapter on screen ("next chapter", "మళ్ళీ").
_NEXT_WORDS = {"తర్వాతి", "తరువాతి", "తర్వాత", "తరువాత", "తదుపరి", "నెక్స్ట్", "next", "following"}
_PREVIOUS_WORDS = {"మునుపటి", "ముందటి", "వెనుకటి", "గత", "previous", "prev", "preceding", "last"}
_AGAIN_WORDS = {"మళ్ళీ", "మళ్లీ", "మరలా", "తిరిగి", "again", "restart", "repeat"}

# --- numbers ----------------------------------------------------------------------------------
_EN_UNITS = [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
]
_EN_TENS = {
    "twenty": 20,
    "thirty": 30,
    "forty": 40,
    "fifty": 50,
    "sixty": 60,
    "seventy": 70,
    "eighty": 80,
    "ninety": 90,
}
_EN_ORD = {
    "first": 1, "second": 2, "third": 3, "fourth": 4, "fifth": 5, "sixth": 6, "seventh": 7,
    "eighth": 8, "ninth": 9, "tenth": 10, "eleventh": 11, "twelfth": 12, "thirteenth": 13,
    "fourteenth": 14, "fifteenth": 15, "sixteenth": 16, "seventeenth": 17, "eighteenth": 18,
    "nineteenth": 19, "twentieth": 20, "thirtieth": 30, "fortieth": 40, "fiftieth": 50,
    "sixtieth": 60, "seventieth": 70, "eightieth": 80, "ninetieth": 90, "hundredth": 100,
}  # fmt: skip
# Colloquial Telugu forms not produced by the normaliser.
_TE_EXTRA_NUMBERS = {
    "మొదటి": 1, "ఒకటో": 1, "రెండో": 2, "మూడో": 3, "నాలుగో": 4, "ఐదో": 5, "అయిదు": 5,
    "ఆరో": 6, "ఏడో": 7, "ఎనిమిదో": 8, "తొమ్మిదో": 9, "పదో": 10, "వంద": 100, "నూరు": 100,
}  # fmt: skip

_ORDINAL_SUFFIX_RE = re.compile(r"^(\d+)(?:st|nd|rd|th|వ|వది|o|ో)?$")
_REF_RE = re.compile(r"(\d+)\s*[:.]\s*(\d+)")
_DIGIT_LETTER_RE = re.compile(r"(?<=\d)(?=[^\d\s])|(?<=[^\d\s])(?=\d)")
_PUNCT_RE = re.compile(r"[,;!?\"'()\[\]{}।॥\-–—/]+")
_TELUGU_DIGITS = str.maketrans("౦౧౨౩౪౫౬౭౮౯", "0123456789")


@dataclass(frozen=True)
class BookInfo:
    code: str
    name_te: str
    name_en: str
    chapter_count: int


@dataclass(frozen=True)
class ParsedReference:
    book_code: str
    chapter: int
    verse: int | None
    matched: str  # the words that identified the book, for debugging/UX


class ReferenceNotFound(ValueError):
    """No Bible book (or a valid chapter) could be identified in the text."""


def normalize(text: str) -> list[str]:
    text = unicodedata.normalize("NFC", text).translate(_TELUGU_DIGITS).lower()
    text = _REF_RE.sub(r"\1 \2", text)  # "3:16" -> "3 16"
    text = text.replace(".", " ").replace(":", " ")
    text = _PUNCT_RE.sub(" ", text)
    text = _DIGIT_LETTER_RE.sub(" ", text)  # "23వ" -> "23 వ", "psalm23" -> "psalm 23"
    # "23 వ" / "23 rd": glue ordinal suffixes back so they don't look like words.
    tokens = text.split()
    out: list[str] = []
    for tok in tokens:
        if out and out[-1].isdigit() and tok in {"వ", "వది", "st", "nd", "rd", "th", "ో"}:
            continue
        out.append(tok)
    return out


# --- number lexicon -------------------------------------------------------------------------
@lru_cache(maxsize=1)
def _te_number_phrases() -> dict[tuple[str, ...], int]:
    phrases: dict[tuple[str, ...], int] = {}
    for n in range(1, MAX_NUMBER + 1):
        phrases[tuple(number_to_telugu(n).split())] = n
        phrases[tuple(ordinal_to_telugu(n).split())] = n
    for word, n in _TE_EXTRA_NUMBERS.items():
        phrases[(word,)] = n
    return phrases


def _parse_number_at(tokens: list[str], i: int) -> tuple[int, int] | None:
    """Parse a number starting at tokens[i]. Returns (value, tokens consumed) or None."""
    tok = tokens[i]
    m = _ORDINAL_SUFFIX_RE.match(tok)
    if m:
        return int(m.group(1)), 1

    # Telugu words: longest phrase first (up to 4 tokens, e.g. "రెండు వందల ఒకటి").
    phrases = _te_number_phrases()
    for length in range(min(4, len(tokens) - i), 0, -1):
        value = phrases.get(tuple(tokens[i : i + length]))
        if value is not None:
            return value, length

    # English words: [one] hundred [and] twenty three / twenty-third / sixteenth
    value, j = 0, i
    if j < len(tokens) and tokens[j] in _EN_UNITS[1:10] and j + 1 < len(tokens) and tokens[j + 1] == "hundred":
        value, j = _EN_UNITS.index(tokens[j]) * 100, j + 2
    elif j < len(tokens) and tokens[j] == "hundred":
        value, j = 100, j + 1
    if value and j < len(tokens) and tokens[j] == "and":
        j += 1
    if j < len(tokens) and tokens[j] in _EN_TENS:
        value, j = value + _EN_TENS[tokens[j]], j + 1
        if j < len(tokens) and tokens[j] in _EN_UNITS[1:10]:
            value, j = value + _EN_UNITS.index(tokens[j]), j + 1
        elif j < len(tokens) and tokens[j] in _EN_ORD and _EN_ORD[tokens[j]] < 10:
            value, j = value + _EN_ORD[tokens[j]], j + 1
    elif j < len(tokens) and tokens[j] in _EN_UNITS[1:]:
        value, j = value + _EN_UNITS.index(tokens[j]), j + 1
    elif j < len(tokens) and tokens[j] in _EN_ORD:
        value, j = value + _EN_ORD[tokens[j]], j + 1
    if value:
        return value, j - i
    return None


# --- book matching --------------------------------------------------------------------------
@dataclass(frozen=True)
class _Alias:
    code: str
    tokens: tuple[str, ...]


def _variants(name: str) -> set[str]:
    """Spelling variants for a Telugu name: ము/ం endings, without the trailing సువార్త/గ్రంథము."""
    name = name.lower().strip()
    out = {name}
    for suffix in (" సువార్త", " గ్రంథము", " గ్రంథం", " పత్రిక"):
        if name.endswith(suffix):
            out.add(name[: -len(suffix)])
    for v in list(out):
        if v.endswith("ము"):
            out.add(v[:-2] + "ం")
    return {v for v in out if v}


def build_aliases(books: list[BookInfo]) -> list[_Alias]:
    aliases: set[_Alias] = set()
    for book in books:
        numbered = book.code[0].isdigit()
        names: set[str] = set()
        for raw in [book.name_te, book.name_en, *_EXTRA_ALIASES.get(book.code, [])]:
            stem = re.sub(r"^[1-3]\s*", "", raw.strip())
            names |= _variants(stem)
        for name in names:
            tokens = tuple(normalize(name))
            if not tokens:
                continue
            if numbered:
                for prefix in _NUMBER_PREFIXES[int(book.code[0])]:
                    aliases.add(_Alias(book.code, (prefix, *tokens)))
            else:
                aliases.add(_Alias(book.code, tokens))
    # Longest aliases first so "1 యోహాను" beats "యోహాను" and "song of songs" beats "songs".
    return sorted(aliases, key=lambda a: (-len(a.tokens), -sum(map(len, a.tokens))))


def _token_score(spoken: str, alias: str) -> float:
    """1.0 exact, 0.9 inflected (కీర్తనలలో ~ కీర్తనల), fuzzy ratio for STT slips, else 0."""
    if spoken == alias:
        return 1.0
    if len(alias) >= 3 and not alias.isdigit() and spoken.startswith(alias) and len(spoken) - len(alias) <= 5:
        return 0.9
    if len(alias) >= 4 and not alias.isdigit():
        ratio = difflib.SequenceMatcher(None, spoken, alias).ratio()
        if ratio >= 0.82:
            return ratio * 0.95
    return 0.0


def _find_book(tokens: list[str], aliases: list[_Alias]) -> tuple[_Alias, int, int, float] | None:
    """Best (alias, start, end, score) over the token list."""
    best: tuple[_Alias, int, int, float] | None = None
    for alias in aliases:
        n = len(alias.tokens)
        for start in range(len(tokens) - n + 1):
            scores = [_token_score(tokens[start + k], alias.tokens[k]) for k in range(n)]
            if min(scores) == 0:
                continue
            # Number prefixes must match exactly ("1" vs "13" is not a near miss).
            if alias.tokens[0] in _ALL_PREFIXES and scores[0] < 1.0:
                continue
            score = sum(scores) / n + 0.05 * n  # prefer longer, more specific aliases
            if best is None or score > best[3] + 1e-9:
                best = (alias, start, start + n, score)
    return best


_ALL_PREFIXES = {p for ps in _NUMBER_PREFIXES.values() for p in ps}


# --- public API ------------------------------------------------------------------------------
class ReferenceParser:
    def __init__(self, books: list[BookInfo]):
        self.books = {b.code: b for b in books}
        self.aliases = build_aliases(books)

    def parse(
        self,
        text: str,
        current: tuple[str, int] | None = None,
        today: date | None = None,
    ) -> ParsedReference:
        """The passage ``text`` asks for. ``current`` is the chapter on screen, for "next chapter".

        In order: an explicit reference ("యోహాను 3 16"); a well-known passage by name or famous
        words ("ప్రేమ అధ్యాయం", "యెహోవా నా కాపరి"); a step from the current chapter ("తర్వాతి
        అధ్యాయం"); a book alone (its first chapter); a chapter or verse of the current book.
        """
        tokens = normalize(text)
        if not tokens:
            raise ReferenceNotFound("Empty request")
        match = _find_book(tokens, self.aliases)
        if match is not None:
            alias, start, end, _ = match
            numbers = self._numbers(tokens[end:]) or self._numbers(tokens[:start])
            if numbers:
                return self._reference(alias.code, *numbers, " ".join(tokens[start:end]))

        passage = find_passage(tokens, today)
        if passage is not None:
            return self._reference(passage.code, passage.chapter, passage.verse, passage.matched)

        if current is not None and current[0] in self.books:
            step = self._relative(tokens, current)
            if step is not None:
                return step

        if match is not None:
            alias, start, end, _ = match
            return self._reference(alias.code, None, None, " ".join(tokens[start:end]))

        if current is not None and current[0] in self.books:
            numbers = self._numbers(tokens)
            if numbers:
                chapter, verse = numbers
                return self._reference(current[0], chapter or current[1], verse, "current book")
        raise ReferenceNotFound(f"No Bible book recognised in: {text!r}")

    def _reference(self, code: str, chapter: int | None, verse: int | None, matched: str) -> ParsedReference:
        book = self.books[code]
        chapter = chapter or 1
        if book.chapter_count == 1 and verse is None and chapter > 1:
            chapter, verse = 1, chapter  # "Jude 5" means verse 5 of the only chapter
        if chapter > book.chapter_count:
            raise ReferenceNotFound(f"{book.name_en} has {book.chapter_count} chapters, not {chapter}")
        return ParsedReference(code, chapter, verse, matched)

    def _relative(self, tokens: list[str], current: tuple[str, int]) -> ParsedReference | None:
        """Next / previous / same chapter, crossing into the neighbouring book at either end."""
        words = set(tokens)
        code, chapter = current
        if words & _AGAIN_WORDS and not words & (_NEXT_WORDS | _PREVIOUS_WORDS):
            return ParsedReference(code, min(chapter, self.books[code].chapter_count), None, "same chapter")
        step = 1 if words & _NEXT_WORDS else -1 if words & _PREVIOUS_WORDS else 0
        if not step:
            return None
        order = list(self.books)
        i = order.index(code)
        chapter += step
        if chapter < 1:
            if i == 0:
                raise ReferenceNotFound("Already at the first chapter of the Bible")
            code = order[i - 1]
            chapter = self.books[code].chapter_count
        elif chapter > self.books[code].chapter_count:
            if i == len(order) - 1:
                raise ReferenceNotFound("Already at the last chapter of the Bible")
            code, chapter = order[i + 1], 1
        return ParsedReference(code, chapter, None, "next chapter" if step > 0 else "previous chapter")

    @staticmethod
    def _numbers(tokens: list[str]) -> tuple[int | None, int | None] | None:
        """Chapter and verse from the words around the book name, honouring keywords."""
        chapter: int | None = None
        verse: int | None = None
        unlabelled: list[int] = []
        pending: str | None = None  # keyword seen before its number ("chapter 3")
        i = 0
        while i < len(tokens):
            tok = tokens[i]
            if tok in _CHAPTER_WORDS or tok in _VERSE_WORDS:
                kind = "chapter" if tok in _CHAPTER_WORDS else "verse"
                # Telugu puts the number before the keyword ("మూడవ అధ్యాయం"): relabel the number
                # just parsed. English puts it after ("chapter 3"), handled via `pending`.
                telugu_keyword = not tok.isascii()
                if telugu_keyword and pending is None and unlabelled and _is_number_end(tokens, i):
                    value = unlabelled.pop()
                    if kind == "chapter" and chapter is None:
                        chapter = value
                    elif kind == "verse" and verse is None:
                        verse = value
                else:
                    pending = kind
                i += 1
                continue
            parsed = _parse_number_at(tokens, i)
            if parsed is None:
                i += 1
                continue
            value, consumed = parsed
            if pending == "chapter" and chapter is None:
                chapter = value
            elif pending == "verse" and verse is None:
                verse = value
            else:
                unlabelled.append(value)
            pending = None
            i += consumed
        for value in unlabelled:
            if chapter is None:
                chapter = value
            elif verse is None:
                verse = value
        if chapter is None and verse is None:
            return None
        return chapter, verse


def _is_number_end(tokens: list[str], i: int) -> bool:
    """True if the token just before i finishes a number (so a keyword can label it)."""
    prev = tokens[i - 1]
    return (
        bool(_ORDINAL_SUFFIX_RE.match(prev))
        or any(phrase[-1] == prev for phrase in _te_number_phrases())
        or prev in _EN_ORD
        or prev in _EN_UNITS
        or prev in _EN_TENS
    )
