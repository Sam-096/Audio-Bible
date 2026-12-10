"""Bolls Telugu importer: book mapping, HTML cleanup, idempotent upserts. Offline (mocked HTTP)."""

import json
from pathlib import Path

import httpx
import pytest
from sqlalchemy import select

from app.models import Book, Chapter, Verse
from app.services import bolls_import as bolls
from app.services.bolls_import import (
    BOLLS_BOOK_CODES,
    BollsClient,
    BollsError,
    Translation,
    book_code_for,
    book_number_for,
    clean_verse_text,
    resolve_translation,
    telugu_share,
)

DATA = Path(__file__).resolve().parents[1] / "scripts" / "data"
ZWJ, ZWNJ = "‍", "‌"

LANGUAGES = [
    {"language": "Hindi हिन्दी", "translations": [{"short_name": "HIOV", "full_name": "Hindi O.V. (BSI)"}]},
    {"language": "Telugu తెలుగు", "translations": [{"short_name": "TELX", "full_name": "పరిశుద్ధ గ్రంథము"}]},
]
PSA23 = [
    "యెహోవా నా కాపరి<sup> ⓐ </sup> నాకు లేమి కలుగదు.",
    "పచ్చిక గల చోట్ల <i>ఆయన</i> నన్ను పరుండజేయుచున్నాడు<br>శాంతికరమైన జలములయొద్ద నన్ను నడిపించుచున్నాడు.",
    "నా ప్రాణమునకు ఆయన <b>సేదదీర్చుచున్నాడు</b>.",
    "గాఢాంధకారపు లోయలో నేను సంచరించినను &amp; ఏ అపాయమునకు భయపడను.",
    "నా శత్రువుల యెదుట నీవు నాకు భోజనము సిద్ధపరచుదువు.",
    "నేను చిరకాలము యెహోవా మందిరములో నివాసము చేసెదను.",
]


def bulk_rows(psa_text: list[str] = PSA23) -> list[dict]:
    rows = [{"book": 19, "chapter": 23, "verse": i, "text": t} for i, t in enumerate(psa_text, 1)]
    rows += [
        {"book": 43, "chapter": 1, "verse": 1, "text": "ఆదియందు వాక్యముండెను, <S>3056</S>వాక్యము దేవుని యొద్ద ఉండెను."},
        {"book": 19, "chapter": 151, "verse": 1, "text": "అదనపు కీర్తన"},  # outside our 150-chapter canon
        {"book": 67, "chapter": 1, "verse": 1, "text": "ద్వితీయ కాండము"},  # deuterocanon: ignored
        {"book": 1, "chapter": 1, "verse": 2, "text": "<sup>1</sup>"},  # nothing left after cleanup
    ]
    return rows


class FakeBolls:
    """Routes the three Bolls endpoints; records requested URLs."""

    def __init__(self, languages=LANGUAGES, bulk: list[dict] | None = None, chapter: list[dict] | None = None):
        self.languages, self.bulk_data, self.chapter_data = languages, bulk, chapter
        self.urls: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        self.urls.append(url)
        assert request.headers["User-Agent"].startswith("speak-lord-importer")
        if url == bolls.LANGUAGES_URL:
            return httpx.Response(200, json=self.languages)
        if "/static/translations/" in url:
            return httpx.Response(200, json=self.bulk_data) if self.bulk_data is not None else httpx.Response(404)
        if "/get-text/" in url:
            return httpx.Response(200, json=self.chapter_data or [])
        return httpx.Response(404)

    def client(self) -> BollsClient:
        http = httpx.Client(transport=httpx.MockTransport(self.handler), headers={"User-Agent": bolls.USER_AGENT})
        return BollsClient(http, sleep=lambda _: None)


@pytest.fixture
def run(monkeypatch, session_factory):
    import scripts.import_bolls_telugu as cli

    monkeypatch.setattr(cli, "get_session_factory", lambda: session_factory)

    def _run(fake: FakeBolls, *args: str) -> int:
        return cli.main(list(args), client=fake.client())

    return _run


def _verses(session_factory, book: str, chapter: int) -> dict[int, Verse]:
    with session_factory() as db:
        rows = db.scalars(select(Verse).join(Chapter).join(Book).where(Book.code == book, Chapter.number == chapter))
        return {v.number: v for v in rows}


# --- Book mapping ------------------------------------------------------------------------------
def test_bolls_numbers_follow_canonical_book_positions() -> None:
    books = json.loads((DATA / "books.json").read_text(encoding="utf-8"))
    assert len(BOLLS_BOOK_CODES) == 66 == len(set(BOLLS_BOOK_CODES))
    assert {b["position"]: b["code"] for b in books} == {i: c for i, c in enumerate(BOLLS_BOOK_CODES, 1)}


@pytest.mark.parametrize(
    ("number", "code"), [(1, "GEN"), (19, "PSA"), (39, "MAL"), (40, "MAT"), (46, "1CO"), (66, "REV")]
)
def test_book_code_for(number: int, code: str) -> None:
    assert book_code_for(number) == code
    assert book_number_for(code.lower()) == number


@pytest.mark.parametrize("number", [0, 67, 88])
def test_book_numbers_outside_canon(number: int) -> None:
    with pytest.raises(KeyError):
        book_code_for(number)


def test_unknown_book_code() -> None:
    with pytest.raises(BollsError, match=r"GEN..REV"):
        book_number_for("PSALMS")


# --- Text cleanup ------------------------------------------------------------------------------
@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("యెహోవా నా కాపరి<sup> ⓐ </sup> నాకు లేమి కలుగదు.", "యెహోవా నా కాపరి నాకు లేమి కలుగదు."),
        ("మొదటి పంక్తి<br>రెండవ పంక్తి<br/>మూడవది", "మొదటి పంక్తి రెండవ పంక్తి మూడవది"),
        ("<i>ఆయన</i> <b>సేదదీర్చుచున్నాడు</b>", "ఆయన సేదదీర్చుచున్నాడు"),
        ("వాక్యము<S>3056</S> దేవుని", "వాక్యము దేవుని"),
        ('<span class="x">దేవుడు</span> &amp; &quot;ప్రేమ&quot;', 'దేవుడు & "ప్రేమ"'),
        ("దేవుడు <sup>1</sup>, ప్రేమ", "దేవుడు, ప్రేమ"),
        ("  ఆది\n\tయందు  ", "ఆది యందు"),
        ("నమస్కారము ①", "నమస్కారము"),
    ],
)
def test_clean_verse_text(raw: str, expected: str) -> None:
    assert clean_verse_text(raw) == expected


def test_clean_text_keeps_zero_width_joiners_and_composes_nfc() -> None:
    # ZWJ/ZWNJ change how Telugu conjuncts render: they must survive cleanup.
    raw = f"<i>శ్{ZWJ}రీ</i> క్{ZWNJ}ష"
    assert clean_verse_text(raw) == f"శ్{ZWJ}రీ క్{ZWNJ}ష"
    # U+0C46 + U+0C56 (decomposed ai vowel sign) -> U+0C48 under NFC.
    assert clean_verse_text("కై") == "కై"


def test_telugu_share() -> None:
    assert 0.9 < telugu_share(PSA23) <= 1.0
    assert telugu_share(["కైస్తవ"]) == 1.0  # vowel signs are marks, not \w: still a share, never > 1
    assert 0.4 < telugu_share(["యెహోవా Lords"]) < 0.6
    assert telugu_share(["आदि में परमेश्वर ने"]) == 0
    assert telugu_share([]) == 0


# --- Translation discovery ---------------------------------------------------------------------
def _t(code: str, language: str) -> Translation:
    return Translation(code, code.lower(), language)


def test_resolve_translation_explains_when_bolls_has_no_telugu() -> None:
    with pytest.raises(BollsError, match="no Telugu translation"):
        resolve_translation([_t("HIOV", "Hindi"), _t("KJV", "English")], None)


def test_resolve_translation_choices() -> None:
    one = [_t("HIOV", "Hindi"), _t("TELX", "Telugu తెలుగు")]
    assert resolve_translation(one, None).code == "TELX"
    assert resolve_translation(one, "telx").code == "TELX"
    with pytest.raises(BollsError, match="not a Telugu translation"):
        resolve_translation(one, "HIOV")
    two = [*one, _t("TELY", "Telugu")]
    with pytest.raises(BollsError, match=r"TELX .*TELY"):
        resolve_translation(two, None)
    assert resolve_translation(one, "UNLISTED").code == "UNLISTED"  # data is checked before writing


# --- Import (bulk / chapter), idempotency, purge -----------------------------------------------
def test_bulk_import_is_idempotent_and_tags_the_edition(run, session_factory, capsys) -> None:
    fake = FakeBolls(bulk=bulk_rows())
    assert run(fake, "--translation", "TELX") == 0
    assert fake.urls[-1] == "https://bolls.life/static/translations/TELX.json"
    psa = _verses(session_factory, "PSA", 23)
    assert len(psa) == 6
    assert psa[1].text == "యెహోవా నా కాపరి నాకు లేమి కలుగదు."
    assert psa[2].text.startswith("పచ్చిక గల చోట్ల ఆయన నన్ను") and "<" not in psa[2].text
    assert psa[4].text == "గాఢాంధకారపు లోయలో నేను సంచరించినను & ఏ అపాయమునకు భయపడను."
    assert {v.source for v in psa.values()} == {"prototype-bolls"}
    john = _verses(session_factory, "JHN", 1)
    assert john[1].text == "ఆదియందు వాక్యముండెను, వాక్యము దేవుని యొద్ద ఉండెను." and john[1].source == "prototype-bolls"
    assert john[2].source is None  # sample verse Bolls didn't send: untouched
    with session_factory() as db:
        assert db.scalar(select(Chapter).join(Book).where(Book.code == "PSA", Chapter.number == 151)) is None
    out = capsys.readouterr().out
    assert "updated" in out and "1 outside the 66-book canon" in out

    # Second run: same data -> nothing changes.
    assert run(FakeBolls(bulk=bulk_rows()), "--translation", "TELX") == 0
    assert "+0 new, 0 updated, 7 unchanged" in capsys.readouterr().out

    # Changed upstream text -> only that verse is updated (its audio becomes stale via text_hash).
    changed = [*PSA23[:2], "నా ప్రాణమునకు ఆయన సేదదీర్చును.", *PSA23[3:]]
    assert run(FakeBolls(bulk=bulk_rows(changed)), "--translation", "TELX") == 0
    assert "+0 new, 1 updated, 6 unchanged" in capsys.readouterr().out
    assert _verses(session_factory, "PSA", 23)[3].text == "నా ప్రాణమునకు ఆయన సేదదీర్చును."


def test_custom_edition_tag_and_book_filter(run, session_factory) -> None:
    assert run(FakeBolls(bulk=bulk_rows()), "--translation", "TELX", "--book", "JHN", "--edition-tag", "te-test.1") == 0
    assert _verses(session_factory, "JHN", 1)[1].source == "te-test.1"
    assert {v.source for v in _verses(session_factory, "PSA", 23).values()} == {None}  # filtered out


def test_dry_run_writes_nothing(run, session_factory, capsys) -> None:
    before = {n: v.text for n, v in _verses(session_factory, "PSA", 23).items()}
    assert run(FakeBolls(bulk=bulk_rows()), "--translation", "TELX", "--dry-run") == 0
    assert {n: v.text for n, v in _verses(session_factory, "PSA", 23).items()} == before
    assert "would write" in capsys.readouterr().out


def test_chapter_mode(run, session_factory) -> None:
    rows = [{"pk": 1, "verse": i, "text": t} for i, t in enumerate(PSA23, 1)]
    fake = FakeBolls(chapter=rows)
    assert run(fake, "--translation", "TELX", "--mode", "chapter", "--book", "PSA", "--chapter", "23") == 0
    assert fake.urls[-1] == "https://bolls.life/get-text/TELX/19/23/"
    assert _verses(session_factory, "PSA", 23)[1].source == "prototype-bolls"


def test_chapter_mode_unknown_code_returns_empty(run, capsys) -> None:
    assert (
        run(FakeBolls(chapter=[]), "--translation", "NOPE", "--mode", "chapter", "--book", "JHN", "--chapter", "3") == 1
    )
    assert "no verses" in capsys.readouterr().err


def test_no_telugu_on_bolls_is_a_clear_error(run, capsys) -> None:
    assert run(FakeBolls(languages=LANGUAGES[:1])) == 1
    assert "Bolls currently lists no Telugu translation" in capsys.readouterr().err


def test_refuses_non_telugu_data_under_an_unlisted_code(run, session_factory, capsys) -> None:
    hindi = [{"book": 43, "chapter": 1, "verse": 1, "text": "आदि में वचन था"}]
    assert run(FakeBolls(bulk=hindi), "--translation", "MYSTERY") == 1
    assert "doesn't look like Telugu" in capsys.readouterr().err
    assert _verses(session_factory, "JHN", 1)[1].source is None


def test_missing_bulk_file(run, capsys) -> None:
    assert run(FakeBolls(bulk=None), "--translation", "TELX") == 1
    assert "Not found on Bolls" in capsys.readouterr().err


def test_list_translations(run, capsys) -> None:
    assert run(FakeBolls(), "--list") == 0
    out = capsys.readouterr().out
    assert out.index("TELX") < out.index("HIOV")  # Telugu first, starred
    assert "* TELX" in out


def test_purge_edition_removes_only_tagged_rows(run, session_factory, capsys) -> None:
    assert run(FakeBolls(bulk=bulk_rows()), "--translation", "TELX") == 0
    assert run(FakeBolls(), "--purge-edition", "prototype-bolls") == 0
    assert "Purged 7 verse(s)" in capsys.readouterr().out
    assert _verses(session_factory, "PSA", 23) == {}
    with session_factory() as db:
        assert db.scalar(select(Chapter).join(Book).where(Book.code == "PSA", Chapter.number == 23)) is None
        john = db.scalar(select(Chapter).join(Book).where(Book.code == "JHN", Chapter.number == 1))
        assert john.verse_count == 13  # sample verses 2..14 kept


def test_transient_errors_are_retried() -> None:
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(503) if calls["n"] < 3 else httpx.Response(200, json=LANGUAGES)

    client = BollsClient(httpx.Client(transport=httpx.MockTransport(handler)), sleep=lambda _: None)
    assert [t.code for t in client.translations()] == ["HIOV", "TELX"]
    assert calls["n"] == 3


@pytest.mark.parametrize(
    "args", [["--mode", "chapter", "--book", "PSA"], ["--edition-tag", "Bad Tag"], ["--book", "XYZ"]]
)
def test_bad_arguments(run, args: list[str]) -> None:
    with pytest.raises(SystemExit) as exc:
        run(FakeBolls(), *args)
    assert exc.value.code == 2
