import pytest

from app.services.telugu_normalizer import (
    build_speech_text,
    normalize_text,
    number_to_telugu,
    ordinal_to_telugu,
)


@pytest.mark.parametrize(
    ("n", "words"),
    [
        (0, "సున్నా"),
        (1, "ఒకటి"),
        (12, "పన్నెండు"),
        (19, "పందొమ్మిది"),
        (20, "ఇరవై"),
        (23, "ఇరవై మూడు"),
        (99, "తొంభై తొమ్మిది"),
        (100, "వంద"),
        (101, "నూట ఒకటి"),
        (150, "నూట యాభై"),
        (176, "నూట డెబ్బై ఆరు"),
        (200, "రెండు వందలు"),
        (365, "మూడు వందల అరవై ఐదు"),
        (1000, "వెయ్యి"),
        (1189, "వెయ్యి నూట ఎనభై తొమ్మిది"),
        (3000, "మూడు వేలు"),
        (31102, "మూడు ఒకటి ఒకటి సున్నా రెండు"),
    ],
)
def test_number_to_telugu(n: int, words: str) -> None:
    assert number_to_telugu(n) == words


@pytest.mark.parametrize(
    ("n", "words"),
    [(1, "ఒకటవ"), (2, "రెండవ"), (10, "పదవ"), (20, "ఇరవయ్యవ"), (23, "ఇరవై మూడవ"), (100, "వందవ"), (150, "నూట యాభయ్యవ")],
)
def test_ordinal_to_telugu(n: int, words: str) -> None:
    assert ordinal_to_telugu(n) == words


def test_normalize_expands_references_and_digits() -> None:
    assert normalize_text("కీర్తన 23:1 చూడుము") == "కీర్తన ఇరవై మూడవ అధ్యాయము, ఒకటవ వచనము చూడుము"
    # Telugu digits are mapped first.
    assert normalize_text("౧౨ గోత్రములు") == "పన్నెండు గోత్రములు"


def test_normalize_strips_noise_and_whitespace() -> None:
    assert normalize_text("  [యెహోవా]  నా\n కాపరి* ") == "యెహోవా నా కాపరి"


def test_speech_text_with_reference() -> None:
    text = build_speech_text("యెహోవా నా కాపరి", book_name_te="కీర్తనల గ్రంథము", chapter=23, verse=1, announce_reference=True)
    assert text.startswith("కీర్తనల గ్రంథము, ఇరవై మూడవ అధ్యాయము, ఒకటవ వచనము.")
    assert text.endswith("యెహోవా నా కాపరి")
    assert not any(ch.isdigit() for ch in text)


def test_split_phrases_pauses_by_punctuation() -> None:
    from app.services.telugu_normalizer import split_phrases

    text = "యెహోవా నా కాపరి; నాకు లేమి కలుగదు. నీవు నాకు తోడైయుందువు, నీ దండము నన్ను ఆదరించును."
    assert split_phrases(text) == [
        ("యెహోవా నా కాపరి;", 550),
        ("నాకు లేమి కలుగదు.", 750),
        ("నీవు నాకు తోడైయుందువు,", 300),
        ("నీ దండము నన్ను ఆదరించును.", 0),
    ]


def test_split_phrases_keeps_closing_quotes_and_merges_fragments() -> None:
    from app.services.telugu_normalizer import split_phrases

    assert split_phrases("ఆయన, “నేనే మార్గము.” అని చెప్పెను") == [
        ("ఆయన, “నేనే మార్గము.”", 750),
        ("అని చెప్పెను", 0),
    ]
    assert split_phrases("ఒకే వాక్యము") == [("ఒకే వాక్యము", 0)]
    assert split_phrases("3.5 వచనము") == [("3.5 వచనము", 0)]  # no space: not a boundary
