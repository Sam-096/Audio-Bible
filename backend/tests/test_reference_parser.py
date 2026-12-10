import json
from pathlib import Path

import pytest

from app.services.reference_parser import BookInfo, ReferenceNotFound, ReferenceParser, normalize

DATA = Path(__file__).resolve().parents[1] / "scripts" / "data"


@pytest.fixture(scope="module")
def parser() -> ReferenceParser:
    books = json.loads((DATA / "books.json").read_text(encoding="utf-8"))
    return ReferenceParser([BookInfo(b["code"], b["name_te"], b["name_en"], b["chapters"]) for b in books])


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        # Telugu: official names, short names, inflections, ordinals, cardinals, digits
        ("యోహాను సువార్త మూడవ అధ్యాయం పదహారవ వచనం", ("JHN", 3, 16)),
        ("కీర్తనలు 23", ("PSA", 23, None)),
        ("కీర్తనల గ్రంథము ఇరవై మూడవ అధ్యాయము", ("PSA", 23, None)),
        ("కీర్తన ఇరవై మూడు ఒకటి", ("PSA", 23, 1)),
        ("కీర్తనలలో 119 వ అధ్యాయం 105 వ వచనం", ("PSA", 119, 105)),
        ("సామెతలు 3వ అధ్యాయం 5వ వచనం", ("PRO", 3, 5)),
        ("అధ్యాయం మూడు వచనం పదహారు యోహాను", ("JHN", 3, 16)),
        ("ఆదికాండము ఒకటవ అధ్యాయం", ("GEN", 1, None)),
        ("ఆదికాండం నూట యాభై", None),  # Genesis has 50 chapters
        ("మొదటి కొరింథీయులకు 13 4", ("1CO", 13, 4)),
        ("రెండవ తిమోతికి మూడవ అధ్యాయం పదహారవ వచనం", ("2TI", 3, 16)),
        ("మూడవ యోహాను", ("3JN", 1, None)),
        ("రోమా పత్రిక 8 28", ("ROM", 8, 28)),
        ("ప్రకటన గ్రంథం 22", ("REV", 22, None)),
        ("౨౩ వ కీర్తన", ("PSA", 23, None)),  # Telugu digits, number before the book
        # English
        ("John 3:16", ("JHN", 3, 16)),
        ("1 John 4:8", ("1JN", 4, 8)),
        ("first john chapter four verse eight", ("1JN", 4, 8)),
        ("play Psalm twenty three verse one", ("PSA", 23, 1)),
        ("Psalm one hundred and nineteen", ("PSA", 119, None)),
        ("Psalm 23rd", ("PSA", 23, None)),
        ("Song of Solomon 2", ("SNG", 2, None)),
        ("Mathew 5", ("MAT", 5, None)),  # STT spelling slip
        ("Jude 5", ("JUD", 1, 5)),  # single-chapter book: the number is a verse
        ("Genesis", ("GEN", 1, None)),
    ],
)
def test_parses_references(parser: ReferenceParser, text: str, expected: tuple | None) -> None:
    if expected is None:
        with pytest.raises(ReferenceNotFound):
            parser.parse(text)
        return
    ref = parser.parse(text)
    assert (ref.book_code, ref.chapter, ref.verse) == expected


def test_john_vs_first_john(parser: ReferenceParser) -> None:
    assert parser.parse("యోహాను 1").book_code == "JHN"
    assert parser.parse("1 యోహాను 1").book_code == "1JN"
    assert parser.parse("john 1 1").book_code == "JHN"


@pytest.mark.parametrize("text", ["", "hello world", "ఈ రోజు వాతావరణం ఎలా ఉంది", "psalm 200"])
def test_rejects_non_references(parser: ReferenceParser, text: str) -> None:
    with pytest.raises(ReferenceNotFound):
        parser.parse(text)


def test_normalize_splits_digits_and_references() -> None:
    assert normalize("Psalm23:1") == ["psalm", "23", "1"]
    assert normalize("23వ అధ్యాయం") == ["23", "అధ్యాయం"]
    assert normalize("౧౧౯") == ["119"]
