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


# --- well-known passages, today's verse, requests relative to the chapter on screen -------------
@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("యెహోవా నా కాపరి", ("PSA", 23, 1)),
        ("యెహోవా నా కాపరి నాకు లేమి కలుగదు చదవండి", ("PSA", 23, 1)),
        ("మంచి కాపరి", ("JHN", 10, 11)),
        ("ప్రేమ అధ్యాయం వినిపించండి", ("1CO", 13, 1)),
        ("ప్రేమ అధ్యాయము", ("1CO", 13, 1)),
        ("ప్రభువు ప్రార్థన", ("MAT", 6, 9)),
        ("పరలోకమందున్న మా తండ్రీ", ("MAT", 6, 9)),
        ("కొండ మీది ప్రసంగం", ("MAT", 5, 1)),  # split differently from the table
        ("కొండమీది ప్రసంగాన్ని చదవండి", ("MAT", 5, 1)),  # case ending
        ("దేవుడు లోకమును ఎంతో ప్రేమించెను", ("JHN", 3, 16)),
        ("ఆదియందు వాక్యముండెను", ("JHN", 1, 1)),  # longer phrase beats "ఆదియందు దేవుడు"
        ("సృష్టి", ("GEN", 1, 1)),
        ("పది ఆజ్ఞలు", ("EXO", 20, 1)),
        ("యేసు జననం", ("LUK", 2, 1)),
        ("క్రిస్మస్ కథ", ("LUK", 2, 1)),
        ("తప్పిపోయిన కుమారుడు", ("LUK", 15, 11)),
        ("మంచి సమరయుడు", ("LUK", 10, 25)),
        ("దానియేలు సింహాల గుహ", ("DAN", 6, 1)),  # passage beats the bare book name
        ("యోనా చేప", ("JON", 1, 17)),
        ("ఆత్మ ఫలము", ("GAL", 5, 22)),
        ("సర్వాంగ కవచం", ("EPH", 6, 10)),
        ("విశ్వాస అధ్యాయం", ("HEB", 11, 1)),
        ("నా కృప నీకు చాలును", ("2CO", 12, 9)),
        ("play the lord's prayer", ("MAT", 6, 9)),
        ("the good samaritan", ("LUK", 10, 25)),
        ("love chapter", ("1CO", 13, 1)),
        # An explicit reference always wins over passage words.
        ("కీర్తనలు 91", ("PSA", 91, None)),
        ("యోహాను 10", ("JHN", 10, None)),
        ("ప్రేమ అధ్యాయం 1 కొరింథీ 13 4", ("1CO", 13, 4)),
    ],
)
def test_well_known_passages(parser: ReferenceParser, text: str, expected: tuple) -> None:
    ref = parser.parse(text)
    assert (ref.book_code, ref.chapter, ref.verse) == expected


def test_every_passage_points_at_a_real_chapter(parser: ReferenceParser) -> None:
    from app.services.passages import DAILY_VERSES, PASSAGES

    for p in PASSAGES:
        assert p.chapter <= parser.books[p.code].chapter_count, p.name
    for code, chapter, _ in DAILY_VERSES:
        assert chapter <= parser.books[code].chapter_count


def test_every_phrase_finds_its_own_passage(parser: ReferenceParser) -> None:
    from app.services.passages import PASSAGES

    for p in PASSAGES:
        for phrase in p.phrases:
            ref = parser.parse(phrase)
            assert (ref.book_code, ref.chapter) == (p.code, p.chapter), (phrase, ref)


def test_todays_verse_is_stable_for_a_day_and_changes_daily(parser: ReferenceParser) -> None:
    from datetime import date

    a = parser.parse("నేటి వచనం", today=date(2026, 12, 21))
    assert a == parser.parse("today's verse", today=date(2026, 12, 21))
    b = parser.parse("ఈరోజు వచనం", today=date(2026, 12, 22))
    assert (a.book_code, a.chapter, a.verse) != (b.book_code, b.chapter, b.verse)
    assert a.verse is not None


@pytest.mark.parametrize(
    ("text", "current", "expected"),
    [
        ("తర్వాతి అధ్యాయం", ("MRK", 1), ("MRK", 2, None)),
        ("next chapter", ("MRK", 16), ("LUK", 1, None)),  # into the next book
        ("మునుపటి అధ్యాయం", ("MRK", 1), ("MAT", 28, None)),  # back into the previous book
        ("previous chapter", ("PSA", 23), ("PSA", 22, None)),
        ("మళ్ళీ వినిపించు", ("JHN", 3), ("JHN", 3, None)),
        ("పదవ అధ్యాయం", ("ROM", 1), ("ROM", 10, None)),  # number only: the book on screen
        ("పదహారవ వచనం", ("JHN", 3), ("JHN", 3, 16)),  # verse only: the chapter on screen
        ("chapter 5", ("JAS", 1), ("JAS", 5, None)),
        ("కీర్తనలు 23", ("MRK", 1), ("PSA", 23, None)),  # explicit still wins
    ],
)
def test_requests_relative_to_the_chapter_on_screen(
    parser: ReferenceParser, text: str, current: tuple[str, int], expected: tuple
) -> None:
    ref = parser.parse(text, current=current)
    assert (ref.book_code, ref.chapter, ref.verse) == expected


def test_relative_edges(parser: ReferenceParser) -> None:
    with pytest.raises(ReferenceNotFound):
        parser.parse("previous chapter", current=("GEN", 1))
    with pytest.raises(ReferenceNotFound):
        parser.parse("next chapter", current=("REV", 22))
    with pytest.raises(ReferenceNotFound):
        parser.parse("next chapter")  # nothing on screen to step from
    with pytest.raises(ReferenceNotFound):
        parser.parse("పదవ అధ్యాయం", current=("XXX", 1))  # unknown book on screen is ignored


@pytest.mark.parametrize(
    "text",
    ["చదవండి", "వినిపించండి", "please read", "now", "not now", "హలో", "నమస్కారం", "ok thank you"],
)
def test_ordinary_words_are_not_passages(parser: ReferenceParser, text: str) -> None:
    with pytest.raises(ReferenceNotFound):
        parser.parse(text)
