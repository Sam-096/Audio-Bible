"""AO Lab (bible.helloao.org) Telugu importer: discovery, chapter JSON extraction, ZWJ, tagging,
purge. Offline: HTTP is mocked with fixtures shaped like the real API responses."""

import httpx
import pytest
from sqlalchemy import select

from app.models import Book, Chapter, Verse
from app.services import helloao_import as ao
from app.services.helloao_import import (
    HelloAOClient,
    HelloAOError,
    Translation,
    chapter_verses,
    resolve_translation,
    verse_text,
)
from app.services.text_import import USER_AGENT

ZWJ, ZWNJ = "‍", "‌"


def _translation(tid: str, language: str = "tel", public: bool = False) -> dict:
    license = (
        {"publicDomain": True, "attribution": "not-required"}
        if public
        else {"publicDomain": False, "attribution": "required", "copyleft": True, "commercialUse": "allowed"}
    )
    return {
        "id": tid, "name": f"{tid} పేరు", "englishName": f"{tid} English", "language": language,
        "license": license, "licenseUrl": f"https://example.org/{tid}", "numberOfBooks": 66,
        "totalNumberOfVerses": 31000,
    }  # fmt: skip


TRANSLATIONS = {
    "translations": [
        _translation("eng_kjv", "eng", public=True),
        _translation("tel_irv"),
        _translation("tel_wp", public=True),
    ]
}

# Shaped like tel_wp (plain strings) and tel_irv/tel_otsa (text runs, poem lines, footnote callers).
PSA23 = {
    "number": 23,
    "content": [
        {"type": "hebrew_subtitle", "content": ["దావీదు కీర్తన."]},
        {"type": "line_break", "paragraph": "p"},
        {"type": "verse", "number": 1, "content": ["యెహోవా నా కాపరి నాకు లేమి కలుగదు."]},
        {
            "type": "verse",
            "number": 2,
            "content": [
                {"text": "పచ్చిక గల చోట్ల ఆయన నన్ను పరుండజేయుచున్నాడు", "poem": 1},
                {"lineBreak": True},
                {"text": "శాంతికరమైన జలములయొద్ద నన్ను నడిపించుచున్నాడు.", "poem": 2},
            ],
        },
        {"type": "heading", "content": ["ఉపశీర్షిక"]},
        {"type": "verse", "number": 3, "content": [{"text": "నా ప్రాణమునకు ఆయన సేదదీర్చుచున్నాడు", "poem": 1}, {"noteId": 7}, "."]},  # noqa: E501
        {"type": "verse", "number": 4, "content": [f"శ్{ZWJ}రీ గాఢాంధకారపు లోయలో క్{ZWNJ}ష నేను సంచరించినను."]},
        {"type": "verse", "number": 5, "content": ["నా శత్రువుల యెదుట"]},
        {"type": "line_break"},
        {"type": "verse", "number": 5, "content": ["నీవు నాకు భోజనము సిద్ధపరచుదువు."]},  # same verse continues
        {"type": "verse", "number": 6, "content": [{"text": "నేను చిరకాలము యెహోవా మందిరములో నివాసము చేసెదను.", "wordsOfJesus": True}]},  # noqa: E501
    ],
    "footnotes": [{"noteId": 7, "caller": "+", "text": "లేదా బ్రదికించుచున్నాడు", "reference": {"chapter": 23, "verse": 3}}],
}  # fmt: skip
EXPECTED_PSA23 = {
    1: "యెహోవా నా కాపరి నాకు లేమి కలుగదు.",
    2: "పచ్చిక గల చోట్ల ఆయన నన్ను పరుండజేయుచున్నాడు శాంతికరమైన జలములయొద్ద నన్ను నడిపించుచున్నాడు.",
    3: "నా ప్రాణమునకు ఆయన సేదదీర్చుచున్నాడు.",
    4: f"శ్{ZWJ}రీ గాఢాంధకారపు లోయలో క్{ZWNJ}ష నేను సంచరించినను.",
    5: "నా శత్రువుల యెదుట నీవు నాకు భోజనము సిద్ధపరచుదువు.",
    6: "నేను చిరకాలము యెహోవా మందిరములో నివాసము చేసెదను.",
}


def _chapter(number: int, text: str) -> dict:
    return {"number": number, "content": [{"type": "verse", "number": 1, "content": [text]}], "footnotes": []}


class FakeAO:
    """Routes the three AO Lab endpoints; records requested paths."""

    def __init__(self, translations=TRANSLATIONS, chapters: dict | None = None, books: list | None = None):
        self.translations = translations
        self.chapters = chapters if chapters is not None else {("PSA", 23): PSA23}
        self.books = books if books is not None else [{"id": "PSA", "order": 19, "numberOfChapters": 150}]
        self.paths: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        assert request.headers["User-Agent"] == USER_AGENT
        path = request.url.path
        self.paths.append(path)
        if path == "/api/available_translations.json":
            return httpx.Response(200, json=self.translations)
        parts = path.removeprefix("/api/").removesuffix(".json").split("/")
        if parts[-1] == "books":
            return httpx.Response(200, json={"translation": {"id": parts[0]}, "books": self.books})
        if len(parts) == 3 and (parts[1], int(parts[2])) in self.chapters:
            return httpx.Response(200, json={"chapter": self.chapters[(parts[1], int(parts[2]))]})
        return httpx.Response(404)

    def client(self) -> HelloAOClient:
        http = httpx.Client(transport=httpx.MockTransport(self.handler), headers={"User-Agent": USER_AGENT})
        return HelloAOClient(http, sleep=lambda _: None)


@pytest.fixture
def run(monkeypatch, session_factory):
    import scripts.import_helloao_telugu as cli

    monkeypatch.setattr(cli, "get_session_factory", lambda: session_factory)

    def _run(fake: FakeAO, *args: str) -> int:
        return cli.main(list(args), client=fake.client())

    return _run


def _verses(session_factory, book: str, chapter: int) -> dict[int, Verse]:
    with session_factory() as db:
        rows = db.scalars(select(Verse).join(Chapter).join(Book).where(Book.code == book, Chapter.number == chapter))
        return {v.number: v for v in rows}


# --- Discovery ---------------------------------------------------------------------------------
def test_discovers_only_telugu_translations_with_licenses(run, capsys) -> None:
    assert run(FakeAO(), "--list") == 0
    out = capsys.readouterr().out
    assert "tel_irv" in out and "tel_wp" in out and "eng_kjv" not in out
    assert "public domain" in out and "attribution required, share-alike" in out


def test_list_without_telugu(run, capsys) -> None:
    assert run(FakeAO(translations={"translations": [_translation("eng_kjv", "eng")]}), "--list") == 0
    assert "No Telugu translation" in capsys.readouterr().out


def _t(tid: str, language: str = "tel", public: bool = False) -> Translation:
    return Translation(tid, tid, tid, language, {"publicDomain": public})


def test_resolve_translation() -> None:
    three = [_t("eng_kjv", "eng", True), _t("tel_irv"), _t("tel_otsa"), _t("tel_wp", public=True)]
    assert resolve_translation(three, "TEL_IRV")[0].id == "tel_irv"
    picked, reason = resolve_translation(three, None)
    assert picked.id == "tel_wp" and "public-domain" in reason  # the only public-domain Telugu one
    assert resolve_translation([_t("tel_irv")], None)[0].id == "tel_irv"  # the only Telugu one
    with pytest.raises(HelloAOError, match="not Telugu"):
        resolve_translation(three, "eng_kjv")
    with pytest.raises(HelloAOError, match="No translation 'tel_xyz'"):
        resolve_translation(three, "tel_xyz")
    with pytest.raises(HelloAOError, match="Pass --translation"):
        resolve_translation([_t("tel_irv"), _t("tel_otsa")], None)  # ambiguous, none public domain
    with pytest.raises(HelloAOError, match="none"):
        resolve_translation([_t("eng_kjv", "eng")], None)


# --- Extraction --------------------------------------------------------------------------------
def test_chapter_verses_extracts_clean_text() -> None:
    assert chapter_verses(PSA23) == EXPECTED_PSA23  # subtitle/heading/line_break skipped, footnote dropped


def test_verse_text_preserves_zero_width_joiners() -> None:
    text = verse_text([f"శ్{ZWJ}రీ", {"noteId": 1}, {"text": f"క్{ZWNJ}ష", "poem": 1}, {"lineBreak": True}])
    assert text == f"శ్{ZWJ}రీ క్{ZWNJ}ష"
    assert ZWJ in text and ZWNJ in text


@pytest.mark.parametrize(
    ("content", "expected"),
    [
        (["  ఆది  యందు "], "ఆది యందు"),
        ([{"text": "దేవుడు"}, {"noteId": 3}, {"text": ", ప్రేమ"}], "దేవుడు, ప్రేమ"),
        ([{"heading": "శీర్షిక"}, "వాక్యము"], "వాక్యము"),
        ([{"noteId": 1}], ""),
        (["<i>ఆయన</i> &amp; దేవుడు"], "ఆయన & దేవుడు"),
    ],
)
def test_verse_text_variants(content: list, expected: str) -> None:
    assert verse_text(content) == expected


# --- Import, tagging, purge ------------------------------------------------------------------
def test_chapter_mode_imports_psalm_23_tagged_and_idempotent(run, session_factory, capsys) -> None:
    fake = FakeAO()
    assert run(fake, "--mode", "chapter", "--book", "psa", "--chapter", "23") == 0
    assert fake.paths[-1] == "/api/tel_wp/PSA/23.json"  # auto-picked the public-domain translation
    verses = _verses(session_factory, "PSA", 23)
    assert {n: v.text for n, v in verses.items()} == EXPECTED_PSA23
    assert {v.source for v in verses.values()} == {"prototype-helloao"}
    assert "+0 new, 6 updated" in capsys.readouterr().out  # replaced the 6 sample verses

    assert run(FakeAO(), "--mode", "chapter", "--book", "PSA", "--chapter", "23") == 0
    assert "+0 new, 0 updated, 6 unchanged" in capsys.readouterr().out


def test_licensed_translation_prints_attribution_note(run, capsys) -> None:
    assert run(FakeAO(), "--translation", "tel_irv", "--mode", "chapter", "--book", "PSA", "--chapter", "23") == 0
    out = capsys.readouterr().out
    assert "Credit it" in out and "https://example.org/tel_irv" in out


def test_bulk_mode_fetches_every_chapter_of_listed_canonical_books(run, session_factory, capsys) -> None:
    fake = FakeAO(
        books=[
            {"id": "JHN", "numberOfChapters": 2},
            {"id": "TOB", "numberOfChapters": 1},  # deuterocanon: not imported
            {"id": "JUD", "numberOfChapters": 1},
        ],
        chapters={
            ("JHN", 1): _chapter(1, "ఆదియందు వాక్యముండెను"),
            ("JHN", 2): _chapter(2, "మూడవ దినమున కానాలో వివాహము జరిగెను"),
            ("JUD", 1): _chapter(1, "యేసుక్రీస్తు దాసుడును యాకోబు సహోదరుడునైన యూదా"),
        },
    )
    assert run(fake, "--translation", "tel_wp", "--edition-tag", "te-ao.test") == 0
    assert "/api/tel_wp/TOB/1.json" not in fake.paths
    assert _verses(session_factory, "JHN", 2)[1].source == "te-ao.test"
    assert _verses(session_factory, "JUD", 1)[1].text.startswith("యేసుక్రీస్తు")
    assert _verses(session_factory, "JHN", 1)[2].source is None  # sample verse the source didn't send
    out = capsys.readouterr().out
    assert "books    : 2" in out and "1 outside the 66-book canon" in out


def test_bulk_mode_single_book(run, session_factory) -> None:
    fake = FakeAO(
        books=[{"id": "JHN", "numberOfChapters": 1}, {"id": "JUD", "numberOfChapters": 1}],
        chapters={("JHN", 1): _chapter(1, "ఆదియందు వాక్యముండెను"), ("JUD", 1): _chapter(1, "యూదా")},
    )
    assert run(fake, "--translation", "tel_wp", "--book", "JUD") == 0
    assert not any("/JHN/" in p for p in fake.paths)


def test_dry_run_writes_nothing(run, session_factory, capsys) -> None:
    before = {n: v.text for n, v in _verses(session_factory, "PSA", 23).items()}
    assert run(FakeAO(), "--mode", "chapter", "--book", "PSA", "--chapter", "23", "--dry-run") == 0
    assert {n: v.text for n, v in _verses(session_factory, "PSA", 23).items()} == before
    assert "6 (would write)" in capsys.readouterr().out


def test_purge_removes_only_that_edition(run, session_factory, capsys) -> None:
    assert run(FakeAO(), "--mode", "chapter", "--book", "PSA", "--chapter", "23") == 0
    jhn = FakeAO(chapters={("JHN", 1): _chapter(1, "ఆదియందు వాక్యముండెను")})
    assert run(jhn, "--mode", "chapter", "--book", "JHN", "--chapter", "1", "--edition-tag", "other-edition") == 0
    assert run(FakeAO(), "--purge-edition", "prototype-helloao") == 0
    assert "Purged 6 verse(s)" in capsys.readouterr().out
    assert _verses(session_factory, "PSA", 23) == {}
    john = _verses(session_factory, "JHN", 1)
    assert john[1].source == "other-edition" and len(john) == 14  # other edition + sample verses kept


def test_refuses_non_telugu_text(run, session_factory, capsys) -> None:
    english = FakeAO(chapters={("PSA", 23): _chapter(23, "The LORD is my shepherd; I shall not want.")})
    assert run(english, "--mode", "chapter", "--book", "PSA", "--chapter", "23") == 1
    assert "doesn't look like Telugu" in capsys.readouterr().err
    assert {v.source for v in _verses(session_factory, "PSA", 23).values()} == {None}


def test_missing_chapter_is_a_clear_error(run, capsys) -> None:
    assert run(FakeAO(), "--mode", "chapter", "--book", "PSA", "--chapter", "151") == 1
    assert "Not found on AO Lab" in capsys.readouterr().err


@pytest.mark.parametrize(
    "args",
    [["--mode", "chapter", "--book", "PSA"], ["--edition-tag", "UPPER"], ["--book", "XYZ"], ["--workers", "0"]],
)
def test_bad_arguments(run, args: list[str]) -> None:
    with pytest.raises(SystemExit) as exc:
        run(FakeAO(), *args)
    assert exc.value.code == 2


def test_transient_errors_are_retried() -> None:
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(502) if calls["n"] == 1 else httpx.Response(200, json=TRANSLATIONS)

    client = HelloAOClient(httpx.Client(transport=httpx.MockTransport(handler)), sleep=lambda _: None)
    assert [t.id for t in ao.telugu_translations(client.translations())] == ["tel_irv", "tel_wp"]
    assert calls["n"] == 2


def test_sample_seed_does_not_revert_imported_text(run, session_factory) -> None:
    """The stack's migrate service re-runs the sample seed on every start; it must keep imports."""
    import json

    from app.services.catalog_import import ImportStats, upsert_verses
    from tests.conftest import DATA

    assert run(FakeAO(), "--mode", "chapter", "--book", "PSA", "--chapter", "23") == 0
    sample = next(c for c in json.loads((DATA / "sample_verses.json").read_text(encoding="utf-8"))["chapters"]
                  if c["book"] == "PSA")  # fmt: skip
    stats = ImportStats()
    with session_factory() as db:
        upsert_verses(db, "PSA", 23, {int(n): t for n, t in sample["verses"].items()}, stats, keep_tagged=True)
        db.commit()
    assert stats.verses_kept == 6 and stats.verses_updated == 0
    assert {n: v.text for n, v in _verses(session_factory, "PSA", 23).items()} == EXPECTED_PSA23
    with session_factory() as db:  # an explicit load (seed --file) still overwrites
        upsert_verses(db, "PSA", 23, {1: "కొత్త పాఠము"}, ImportStats())
        db.commit()
    assert _verses(session_factory, "PSA", 23)[1].text == "కొత్త పాఠము"
