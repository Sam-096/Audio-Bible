"""Well-known Bible passages, asked for by name or by their famous words rather than by reference.

People rarely say "మొదటి కొరింథీయులకు పదమూడవ అధ్యాయం"; they say "ప్రేమ అధ్యాయం", or start
quoting: "యెహోవా నా కాపరి". This table maps those requests (Telugu, as the BSI Old Version and
Telugu churches word them, and English) to the passage. Matching is tolerant: words may be run
together or split ("కొండమీది" / "కొండ మీది"), carry case endings ("ప్రసంగాన్ని") or small
speech-recognition slips. An explicit reference always wins (see ReferenceParser.parse).
"""

import difflib
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone


@dataclass(frozen=True)
class Passage:
    name: str  # English label, for logs and the "matched" field
    code: str
    chapter: int
    verse: int | None
    phrases: tuple[str, ...]


def _p(name: str, code: str, chapter: int, verse: int | None, *phrases: str) -> Passage:
    return Passage(name, code, chapter, verse, phrases)


PASSAGES: tuple[Passage, ...] = (
    # Psalms
    _p(
        "The Lord is my shepherd",
        "PSA",
        23,
        1,
        "యెహోవా నా కాపరి",
        "నా కాపరి",
        "కాపరి కీర్తన",
        "lord is my shepherd",
        "shepherd psalm",
    ),
    _p("Psalm of refuge", "PSA", 91, 1, "సర్వోన్నతుని చాటున", "ఆశ్రయ కీర్తన", "కాపుదల కీర్తన", "he who dwells in the shelter"),
    _p("God is our refuge", "PSA", 46, 1, "దేవుడు మనకు ఆశ్రయము", "god is our refuge"),
    _p("The Lord is my light", "PSA", 27, 1, "యెహోవా నాకు వెలుగు", "lord is my light"),
    _p("Bless the Lord, O my soul", "PSA", 103, 1, "నా ప్రాణమా యెహోవాను సన్నుతించుము", "bless the lord o my soul"),
    _p("I lift up my eyes to the hills", "PSA", 121, 1, "కొండలతట్టు నా కన్నులెత్తుచున్నాను", "కొండల తట్టు", "lift up my eyes"),
    _p("Psalm of repentance", "PSA", 51, 1, "పశ్చాత్తాప కీర్తన", "దావీదు పశ్చాత్తాపము", "have mercy on me o god"),
    _p("The longest psalm", "PSA", 119, 1, "పెద్ద కీర్తన", "longest psalm"),
    # Old Testament stories and passages
    _p("Creation", "GEN", 1, 1, "సృష్టి", "ఆదియందు దేవుడు", "సృష్టి కథ", "creation", "in the beginning god"),
    _p("Noah's ark", "GEN", 6, 9, "నోవహు ఓడ", "నోవహు", "జలప్రళయము", "noah", "noahs ark", "the flood"),
    _p("Abraham offers Isaac", "GEN", 22, 1, "ఇస్సాకు బలి", "అబ్రాహాము ఇస్సాకును బలి", "abraham and isaac"),
    _p("Joseph", "GEN", 37, 1, "యోసేపు కథ", "యోసేపు", "joseph"),
    _p("Crossing the Red Sea", "EXO", 14, 1, "ఎర్ర సముద్రము", "red sea"),
    _p("The Ten Commandments", "EXO", 20, 1, "పది ఆజ్ఞలు", "పది ఆజ్ఞల", "ten commandments"),
    _p(
        "The priestly blessing",
        "NUM",
        6,
        24,
        "యెహోవా నిన్ను ఆశీర్వదించి",
        "ఆశీర్వాద వచనము",
        "aaronic blessing",
        "priestly blessing",
    ),
    _p("David and Goliath", "1SA", 17, 1, "దావీదు గొల్యాతు", "గొల్యాతు", "david and goliath", "goliath"),
    _p("The virtuous woman", "PRO", 31, 10, "గుణవతియైన భార్య", "సద్గుణవతి", "virtuous woman", "proverbs 31 woman"),
    _p("The suffering servant", "ISA", 53, 1, "శ్రమపడు సేవకుడు", "suffering servant"),
    _p("Fear not, I am with you", "ISA", 41, 10, "భయపడకుము నేను నీకు తోడైయున్నాను", "fear not for i am with you"),
    _p("Daniel in the lions' den", "DAN", 6, 1, "సింహాల గుహ", "సింహముల గుహ", "lions den"),
    _p("Jonah and the great fish", "JON", 1, 17, "యోనా చేప", "పెద్ద చేప", "jonah and the whale", "great fish"),
    # Gospels
    _p(
        "The birth of Jesus",
        "LUK",
        2,
        1,
        "యేసు జననము",
        "యేసు పుట్టుక",
        "క్రిస్మస్",
        "క్రీస్తు జననము",
        "christmas",
        "birth of jesus",
        "nativity",
    ),
    _p("The Sermon on the Mount", "MAT", 5, 1, "కొండమీది ప్రసంగము", "పర్వత ప్రసంగము", "sermon on the mount"),
    _p("The Beatitudes", "MAT", 5, 3, "ధన్యతలు", "ఆత్మ విషయమై దీనులైనవారు ధన్యులు", "beatitudes"),
    _p(
        "The Lord's Prayer",
        "MAT",
        6,
        9,
        "ప్రభువు ప్రార్థన",
        "పరలోకమందున్న మా తండ్రీ",
        "పరలోక ప్రార్థన",
        "lords prayer",
        "our father in heaven",
    ),
    _p("Do not worry", "MAT", 6, 25, "చింతింపకుడి", "do not worry"),
    _p(
        "Come to me, all who are weary",
        "MAT",
        11,
        28,
        "ప్రయాసపడి భారము మోసికొనుచున్న",
        "నా యొద్దకు రండి",
        "come to me all who are weary",
    ),
    _p("The greatest commandment", "MAT", 22, 37, "ముఖ్యమైన ఆజ్ఞ", "greatest commandment"),
    _p("The Great Commission", "MAT", 28, 18, "గొప్ప ఆజ్ఞ", "సర్వ జనులను శిష్యులనుగా చేయుడి", "great commission"),
    _p("The Resurrection", "MAT", 28, 1, "యేసు పునరుత్థానము", "పునరుత్థానము", "ఈస్టర్", "easter", "resurrection of jesus"),
    _p("The Good Samaritan", "LUK", 10, 25, "మంచి సమరయుడు", "good samaritan"),
    _p("The lost sheep", "LUK", 15, 3, "తప్పిపోయిన గొర్రె", "lost sheep"),
    _p("The prodigal son", "LUK", 15, 11, "తప్పిపోయిన కుమారుడు", "దుబారా కుమారుడు", "prodigal son", "lost son"),
    _p("In the beginning was the Word", "JHN", 1, 1, "ఆదియందు వాక్యముండెను", "in the beginning was the word"),
    _p(
        "For God so loved the world",
        "JHN",
        3,
        16,
        "దేవుడు లోకమును ఎంతో ప్రేమించెను",
        "దేవుడు లోకాన్ని ప్రేమించెను",
        "god so loved the world",
    ),
    _p("Feeding the five thousand", "JHN", 6, 1, "ఐదు రొట్టెలు", "అయిదు రొట్టెలు", "five loaves", "feeding the five thousand"),
    _p("The Good Shepherd", "JHN", 10, 11, "మంచి కాపరి", "good shepherd"),
    _p("Lazarus raised", "JHN", 11, 1, "లాజరు", "lazarus"),
    _p("Let not your heart be troubled", "JHN", 14, 1, "మీ హృదయము కలవరపడనియ్యకుడి", "let not your heart be troubled"),
    _p(
        "I am the way, the truth and the life",
        "JHN",
        14,
        6,
        "నేనే మార్గమును సత్యమును జీవమును",
        "the way the truth and the life",
    ),
    _p("The crucifixion", "JHN", 19, 1, "యేసు సిలువ", "సిలువ మరణము", "సిలువ", "crucifixion", "good friday"),
    # Acts and letters
    _p("Pentecost", "ACT", 2, 1, "పెంతెకొస్తు", "pentecost"),
    _p(
        "All things work together for good",
        "ROM",
        8,
        28,
        "సమస్తమును సమకూడి జరుగుచున్నవి",
        "all things work together for good",
    ),
    _p("The love chapter", "1CO", 13, 1, "ప్రేమ అధ్యాయము", "ప్రేమ గురించి", "love chapter", "love is patient"),
    _p("The resurrection chapter", "1CO", 15, 1, "పునరుత్థాన అధ్యాయము", "resurrection chapter"),
    _p("My grace is sufficient", "2CO", 12, 9, "నా కృప నీకు చాలును", "my grace is sufficient"),
    _p("The fruit of the Spirit", "GAL", 5, 22, "ఆత్మ ఫలము", "fruit of the spirit"),
    _p("The armour of God", "EPH", 6, 10, "సర్వాంగ కవచము", "దేవుని సర్వాంగ కవచము", "armour of god", "armor of god"),
    _p("Do not be anxious", "PHP", 4, 6, "దేనిని గూర్చియు చింతపడకుడి", "do not be anxious"),
    _p("I can do all things", "PHP", 4, 13, "నన్ను బలపరచువానియందే", "i can do all things through christ"),
    _p("The faith chapter", "HEB", 11, 1, "విశ్వాస అధ్యాయము", "విశ్వాసము గురించి", "faith chapter", "hall of faith"),
    _p("A new heaven and a new earth", "REV", 21, 1, "క్రొత్త ఆకాశము", "new heaven and a new earth"),
)

# "Today's verse": one of these, the same for everyone on a given day (India time).
DAILY_PHRASES = (
    "నేటి వచనము",
    "ఈరోజు వచనము",
    "ఈ రోజు వచనము",
    "దిన వచనము",
    "today's verse",
    "todays verse",
    "verse of the day",
)
DAILY_VERSES: tuple[tuple[str, int, int], ...] = (
    ("PSA", 23, 1), ("JHN", 3, 16), ("PHP", 4, 13), ("ISA", 41, 10), ("PSA", 46, 1),
    ("MAT", 11, 28), ("ROM", 8, 28), ("PRO", 3, 5), ("JHN", 14, 6), ("2CO", 12, 9),
    ("PSA", 27, 1), ("PHP", 4, 6), ("PSA", 121, 1), ("GAL", 5, 22), ("PSA", 91, 1),
    ("JHN", 14, 1), ("PSA", 103, 1), ("1CO", 13, 4), ("MAT", 6, 33), ("HEB", 11, 1),
)  # fmt: skip
_IST = timezone(timedelta(hours=5, minutes=30))


def _variants(phrase: str) -> set[str]:
    """The phrase as said: lower case, spaces dropped, with ము/ం written either way."""
    s = phrase.lower().replace("'", "").replace(" ", "")
    out = {s}
    if s.endswith("ము"):
        out.add(s[:-2] + "ం")
    return out


def _similarity(spoken: str, target: str) -> float:
    if spoken == target:
        return 1.0
    if target.isascii():
        if spoken in (target + "s", target + "es"):
            return 0.95
    # Telugu case endings and plurals: "ప్రసంగాన్ని" ~ "ప్రసంగము" (shared stem, short tail).
    elif len(target) >= 5 and spoken.startswith(target[:-2]) and abs(len(spoken) - len(target)) <= 5:
        return 0.92
    if len(target) < 6:
        return 0.0  # short names must be said as they are ("సిలువ", "లాజరు")
    ratio = difflib.SequenceMatcher(None, spoken, target, autojunk=False).ratio()
    return ratio if ratio >= 0.84 else 0.0


def _best_window(tokens: list[str], phrase: str) -> float:
    """Best similarity of ``phrase`` against any run of spoken words joined without spaces."""
    words = phrase.split()
    best = 0.0
    for target in _variants(phrase):
        for size in {max(1, len(words) - 1), len(words), len(words) + 1}:
            for start in range(0, max(0, len(tokens) - size) + 1):
                spoken = "".join(tokens[start : start + size]).replace("'", "")
                if spoken:
                    best = max(best, _similarity(spoken, target))
    return best


@dataclass(frozen=True)
class PassageMatch:
    code: str
    chapter: int
    verse: int | None
    matched: str
    score: float


def find_passage(tokens: list[str], today: date | None = None) -> PassageMatch | None:
    """The well-known passage (or today's verse) these spoken words ask for, if any."""
    if any(_best_window(tokens, p) >= 0.92 for p in DAILY_PHRASES):
        day = today or datetime.now(_IST).date()
        code, chapter, verse = DAILY_VERSES[day.toordinal() % len(DAILY_VERSES)]
        return PassageMatch(code, chapter, verse, "today's verse", 1.0)
    best: PassageMatch | None = None
    for passage in PASSAGES:
        for phrase in passage.phrases:
            score = _best_window(tokens, phrase)
            if not score:
                continue
            score += 0.004 * len(phrase.replace(" ", ""))  # the more specific phrase wins
            if best is None or score > best.score:
                best = PassageMatch(passage.code, passage.chapter, passage.verse, passage.name, score)
    return best
