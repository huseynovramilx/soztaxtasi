"""Azerbaijani (az-AZ) Unicode normalization, locale-exact casing, and word-shape validation."""

from __future__ import annotations
import re
import unicodedata

AZ_LOWER_ALPHABET = "abcçdeəfgğhxıijkqlmnoöprsştuvyz"
AZ_UPPER_ALPHABET = "ABCÇDEƏFGĞHXIİJKQLMNOÖPRSŞTUVYZ"  # Note: İ is single codepoint U+0130 below

AZ_LOWER_CHARS: tuple[str, ...] = (
    "a", "b", "c", "ç", "d", "e", "ə", "f", "g", "ğ", "h", "x",
    "ı", "i", "j", "k", "q", "l", "m", "n", "o", "ö", "p", "r",
    "s", "ş", "t", "u", "ü", "v", "y", "z",
)

AZ_UPPER_CHARS: tuple[str, ...] = (
    "A", "B", "C", "Ç", "D", "E", "Ə", "F", "G", "Ğ", "H", "X",
    "I", "İ", "J", "K", "Q", "L", "M", "N", "O", "Ö", "P", "R",
    "S", "Ş", "T", "U", "Ü", "V", "Y", "Z",
)

assert len(AZ_LOWER_CHARS) == 32
assert len(AZ_UPPER_CHARS) == 32

AZ_LOWER_SET = frozenset(AZ_LOWER_CHARS)
AZ_UPPER_SET = frozenset(AZ_UPPER_CHARS)

AZ_VOWELS = frozenset(("a", "e", "ə", "ı", "i", "o", "ö", "u", "ü"))
AZ_BACK_VOWELS = frozenset(("a", "ı", "o", "u"))
AZ_FRONT_VOWELS = frozenset(("e", "ə", "i", "ö", "ü"))

_LOWER_TO_UPPER = dict(zip(AZ_LOWER_CHARS, AZ_UPPER_CHARS))
_UPPER_TO_LOWER = dict(zip(AZ_UPPER_CHARS, AZ_LOWER_CHARS))

# Common lookalikes / legacy encodings in Azerbaijani digital text
_LOOKALIKE_MAP = str.maketrans({
    "\u04d9": "ə",  # Cyrillic small schwa ә -> Latin ə
    "\u04d8": "Ə",  # Cyrillic capital schwa Ә -> Latin Ə
    "\u0259": "ə",  # Standard Latin small schwa
    "\u018f": "Ə",  # Standard Latin capital schwa
    "\u01dd": "ə",  # Turned e ǝ -> ə
    "\u018e": "Ə",  # Reversed E Ǝ -> Ə
    "î": "i",
    "â": "a",
    "û": "u",
})

_TRIPLE_REPEAT_RE = re.compile(r"(.)\1\1")


def sanitize_text(text: str) -> str:
    """Normalize Unicode NFC, fix combining dotted-I sequences, and repair schwa lookalikes."""
    # Handle decomposed I + combining dot above before NFC so İ stays single U+0130
    text = text.replace("I\u0307", "İ").replace("i\u0307", "i")
    text = unicodedata.normalize("NFC", text)
    return text.translate(_LOOKALIKE_MAP)


def az_lower(text: str) -> str:
    """Locale-accurate Azerbaijani lowercase conversion (I -> ı, İ -> i, Ə -> ə)."""
    text = sanitize_text(text)
    out: list[str] = []
    for ch in text:
        if ch in _UPPER_TO_LOWER:
            out.append(_UPPER_TO_LOWER[ch])
        else:
            out.append(ch.lower())
    return "".join(out)


def az_upper(text: str) -> str:
    """Locale-accurate Azerbaijani uppercase conversion (i -> İ, ı -> I, ə -> Ə)."""
    text = sanitize_text(text)
    out: list[str] = []
    for ch in text:
        if ch in _LOWER_TO_UPPER:
            out.append(_LOWER_TO_UPPER[ch])
        else:
            out.append(ch.upper())
    return "".join(out)


def last_vowel(word: str) -> str | None:
    """Return the final Azerbaijani vowel in a lowercase word, or None."""
    for ch in reversed(word):
        if ch in AZ_VOWELS:
            return ch
    return None


def harmony_2way(word: str) -> str:
    """Return 'a' for back-vowel stems and 'ə' for front-vowel stems."""
    lv = last_vowel(word)
    if lv in AZ_BACK_VOWELS:
        return "a"
    return "ə"


def harmony_4way(word: str) -> str:
    """Return 'ı', 'i', 'u', or 'ü' according to 4-way Azerbaijani vowel harmony."""
    lv = last_vowel(word)
    if lv in ("a", "ı"):
        return "ı"
    if lv in ("o", "u"):
        return "u"
    if lv in ("ö", "ü"):
        return "ü"
    return "i"


def is_valid_scrabble_form(word: str, min_len: int = 2, max_len: int = 15) -> bool:
    """Validate that a lowercase surface word is legal on a 15x15 Azerbaijani Scrabble board."""
    if not (min_len <= len(word) <= max_len):
        return False
    if word[0] == "ğ":
        return False
    if not all(ch in AZ_LOWER_SET for ch in word):
        return False
    if not any(ch in AZ_VOWELS for ch in word):
        return False
    if _TRIPLE_REPEAT_RE.search(word):
        return False
    return True


if __name__ == "__main__":
    # Quick self-check of critical Azerbaijani casing invariants
    sample = "İşıqlı Azərbaycan Şəhərləri"
    low = az_lower(sample)
    assert low == "işıqlı azərbaycan şəhərləri", f"Unexpected lower: {low}"
    up = az_upper(low)
    assert up == "İŞIQLI AZƏRBAYCAN ŞƏHƏRLƏRİ", f"Unexpected upper: {up}"
    assert az_lower("Әhməd") == "əhməd"
    print("normalize_az self-check passed:", low, "->", up)
