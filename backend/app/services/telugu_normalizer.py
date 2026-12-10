"""Telugu text normalisation for TTS.

TTS engines read raw digits poorly (or in English), so before synthesis we:
  * NFC-normalise and collapse whitespace,
  * map Telugu digits (౦-౯) to ASCII,
  * expand ``23:1`` style references into "ఇరవై మూడవ అధ్యాయము, ఒకటవ వచనము",
  * expand every remaining number into Telugu words ("150" -> "నూట యాభై"),
  * strip symbols engines tend to vocalise ("[", "*", "¶", ...).

Pure Python, no dependencies — shared by the API (for staleness hashing) and the worker.
"""

import re
import unicodedata

_TELUGU_DIGITS = str.maketrans("౦౧౨౩౪౫౬౭౮౯", "0123456789")

_ONES = [
    "సున్నా", "ఒకటి", "రెండు", "మూడు", "నాలుగు", "ఐదు", "ఆరు", "ఏడు", "ఎనిమిది", "తొమ్మిది",
    "పది", "పదకొండు", "పన్నెండు", "పదమూడు", "పద్నాలుగు", "పదిహేను", "పదహారు", "పదిహేడు",
    "పద్దెనిమిది", "పందొమ్మిది",
]  # fmt: skip
_TENS = {
    2: "ఇరవై", 3: "ముప్పై", 4: "నలభై", 5: "యాభై",
    6: "అరవై", 7: "డెబ్బై", 8: "ఎనభై", 9: "తొంభై",
}  # fmt: skip

_VOWEL_SIGN_I = "ి"  # ి
_VOWEL_SIGN_U = "ు"  # ు
_VOWEL_SIGN_AI = "ై"  # ై

_REFERENCE_RE = re.compile(r"(\d{1,3})\s*:\s*(\d{1,3})")
_NUMBER_RE = re.compile(r"\d+")
_NOISE_RE = re.compile(r"[\[\]{}<>*#_~^|\\¶§†‡•]")
_SPACE_RE = re.compile(r"\s+")


def _below_100(n: int) -> str:
    if n < 20:
        return _ONES[n]
    tens, ones = divmod(n, 10)
    return _TENS[tens] if ones == 0 else f"{_TENS[tens]} {_ONES[ones]}"


def _below_1000(n: int) -> str:
    if n < 100:
        return _below_100(n)
    hundreds, rest = divmod(n, 100)
    if rest == 0:
        return "వంద" if hundreds == 1 else f"{_ONES[hundreds]} వందలు"
    # Combining forms: 101 -> "నూట ఒకటి", 201 -> "రెండు వందల ఒకటి"
    head = "నూట" if hundreds == 1 else f"{_ONES[hundreds]} వందల"
    return f"{head} {_below_100(rest)}"


def number_to_telugu(n: int) -> str:
    """Cardinal number in Telugu words. 0..9999 spelled out; larger numbers read digit by digit."""
    if n < 0:
        raise ValueError("negative numbers are not supported")
    if n < 1000:
        return _below_1000(n)
    if n < 10000:
        thousands, rest = divmod(n, 1000)
        if rest == 0:
            return "వెయ్యి" if thousands == 1 else f"{_ONES[thousands]} వేలు"
        head = "వెయ్యి" if thousands == 1 else f"{_ONES[thousands]} వేల"
        return f"{head} {_below_1000(rest)}"
    return " ".join(_ONES[int(d)] for d in str(n))


def ordinal_to_telugu(n: int) -> str:
    """Ordinal ("1st" -> "ఒకటవ", "20th" -> "ఇరవయ్యవ", "23rd" -> "ఇరవై మూడవ")."""
    if n <= 0:
        raise ValueError("ordinals start at 1")
    words = number_to_telugu(n)
    head, _, last = words.rpartition(" ")
    if last.endswith((_VOWEL_SIGN_I, _VOWEL_SIGN_U)):
        last = last[:-1] + "వ"
    elif last.endswith(_VOWEL_SIGN_AI):
        last = last[:-1] + "య్యవ"
    else:
        last = last + "వ"
    return f"{head} {last}" if head else last


def reference_to_telugu(chapter: int, verse: int) -> str:
    return f"{ordinal_to_telugu(chapter)} అధ్యాయము, {ordinal_to_telugu(verse)} వచనము"


def normalize_text(text: str) -> str:
    """Normalise a verse (or any Telugu sentence) into speakable text."""
    text = unicodedata.normalize("NFC", text).translate(_TELUGU_DIGITS)
    text = _NOISE_RE.sub(" ", text)
    text = _REFERENCE_RE.sub(
        lambda m: (
            reference_to_telugu(int(m.group(1)), int(m.group(2))) if int(m.group(1)) and int(m.group(2)) else m.group(0)
        ),
        text,
    )
    text = _NUMBER_RE.sub(lambda m: f" {number_to_telugu(int(m.group(0)))} ", text)
    return _SPACE_RE.sub(" ", text).strip()


def build_speech_text(
    verse_text: str,
    *,
    book_name_te: str | None = None,
    chapter: int | None = None,
    verse: int | None = None,
    announce_reference: bool = False,
) -> str:
    """Final text handed to the TTS engine, optionally prefixed with a spoken reference."""
    body = normalize_text(verse_text)
    if announce_reference and book_name_te and chapter and verse:
        prefix = normalize_text(f"{book_name_te}, {reference_to_telugu(chapter, verse)}.")
        return f"{prefix} {body}"
    return body
