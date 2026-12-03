"""Extract clean, pure Azerbaijani definitions from Azərbaycanca Vikilüğət XML dump."""

from __future__ import annotations
import bz2
from pathlib import Path
import re
import xml.etree.ElementTree as ET

from normalize_az import az_lower, is_valid_scrabble_form, sanitize_text

_REF_RE = re.compile(r"<ref[^>]*>.*?</ref>|<ref[^/>]*/\s*>", re.DOTALL | re.IGNORECASE)
_HTML_TAG_RE = re.compile(r"</?[a-zA-Z0-9]+(?:\s[^>]*)?>")
_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)
_WIKILINK_PIPED_RE = re.compile(r"\[\[(?:[^|\]]+\|)?([^\]]+)\]\]")
_TEMPLATE_RE = re.compile(r"\{\{[^{}]*\}\}")
_QUOTES_RE = re.compile(r"'{2,}")
_MULTISPACE_RE = re.compile(r"\s+")
_MISSING_DOT_SPACE_RE = re.compile(r"\.([A-ZÇƏĞIİÖŞÜ])")
_ABBREV_END_RE = re.compile(r"(?:\bvə\s+s|\bs|\bməs|\bə|\bb\.e|\bm\.ə|\bata|\byəni)\.$", re.IGNORECASE)

_LATIN_AZ_ALLOWED_RE = re.compile(
    r"^[0-9a-zA-ZçəğıiöşüÇƏĞIİÖŞÜ\s.,;:()\-–—«»\"'/+%°!?]+$"
)

_NON_AZ_SINGLE_STUBS = frozenset({"özel", "evet", "hayır", "kelime", "isim", "fiil"})


def _balance_parentheses(text: str, was_truncated: bool) -> str:
    """Guarantee balanced '(' and ')' with zero orphan or unclosed parens."""
    # Remove any stray ')' that appear before a matching '('
    out_chars: list[str] = []
    depth = 0
    for ch in text:
        if ch == "(":
            depth += 1
            out_chars.append(ch)
        elif ch == ")":
            if depth > 0:
                depth -= 1
                out_chars.append(ch)
        else:
            out_chars.append(ch)
    s = "".join(out_chars).strip()

    if depth > 0:
        if was_truncated:
            # Drop trailing incomplete parenthetical cut off by length limit
            last_open = s.rfind("(")
            if last_open >= 12:
                s = s[:last_open].rstrip(" ,;:-–—.")
                return f"{s}."
        s = s.rstrip(".… ")
        s = f"{s}{')' * depth}."
    return s


def truncate_on_word_boundary(text: str, max_chars: int = 135) -> str:
    """Truncate cleanly at a sentence, clause, or word boundary — never mid-word or mid-paren."""
    text = text.strip(" ,;:-–—")
    if len(text) <= max_chars:
        return _balance_parentheses(text, was_truncated=False)

    sent_idx = text.find(". ")
    if 6 <= sent_idx <= max_chars - 1 and not _ABBREV_END_RE.search(text[: sent_idx + 1]):
        return _balance_parentheses(text[: sent_idx + 1], was_truncated=False)

    cut = text[:max_chars]
    last_space = cut.rfind(" ")
    if last_space > 25:
        cut = cut[:last_space]
    cut = cut.rstrip(" ,;:-–—(")
    return _balance_parentheses(f"{cut}…", was_truncated=True)


def _find_first_sentence_end(s: str) -> int:
    """Find index of '.' ending the first concise definition sentence (ignoring abbreviations)."""
    pos = 0
    while True:
        idx = s.find(". ", pos)
        if idx < 0:
            return -1
        prefix = s[: idx + 1]
        # Don't split inside open parentheses or right after common abbreviations
        if idx >= 5 and prefix.count("(") == prefix.count(")") and not _ABBREV_END_RE.search(prefix):
            return idx
        pos = idx + 2


def clean_wikitext_definition(raw_line: str, headword: str) -> str:
    s = _COMMENT_RE.sub(" ", raw_line)
    s = _REF_RE.sub(" ", s)
    for _ in range(4):
        next_s = _TEMPLATE_RE.sub(" ", s)
        if next_s == s:
            break
        s = next_s
    s = re.sub(r"\[\[(?:Şəkil|File|Image):[^\]]+\]\]", " ", s, flags=re.IGNORECASE)
    s = _WIKILINK_PIPED_RE.sub(r"\1", s)
    s = _HTML_TAG_RE.sub("", s)
    s = _QUOTES_RE.sub("", s)
    s = sanitize_text(s)
    s = _MISSING_DOT_SPACE_RE.sub(r". \1", s)

    # Split off secondary sub-senses marked by '//' (spaced or unspaced)
    s = re.split(r"\s*//\s*", s)[0]
    # Collapse '..' / '...' ellipses used inside literary examples
    s = re.sub(r"\.{2,}", " ", s)
    s = _MULTISPACE_RE.sub(" ", s).strip()

    # Cut off literary quotation / example tails (" – ...", " — ...", " _")
    for sep in (" – ", " — ", " _"):
        idx = s.find(sep)
        if idx >= 8:
            s = s[:idx].strip()

    dot_idx = _find_first_sentence_end(s)
    if dot_idx >= 5:
        s = s[: dot_idx + 1].strip()

    low_hw = az_lower(headword)
    if az_lower(s).startswith(f"{low_hw}, "):
        s = s[len(headword) + 2 :].strip()
    elif az_lower(s).startswith(f"{low_hw} — "):
        s = s[len(headword) + 3 :].strip()
    elif az_lower(s).startswith(f"{low_hw} - "):
        s = s[len(headword) + 3 :].strip()

    # Strip leading/trailing punctuation WITHOUT stripping closing ')'
    s = s.lstrip(" -–—:;,.()")
    s = s.rstrip(" -–—:;,.(")
    if len(s) < 4:
        return ""
    if "{" in s or "}" in s or "[" in s or "]" in s or "|" in s or "//" in s or ".." in s:
        return ""
    if not _LATIN_AZ_ALLOWED_RE.match(s):
        return ""

    # Reject bare cross-reference stubs ("Bax ..."), tautologies ("Xalq."), and Turkish 1-word stubs
    norm_core = az_lower(s.rstrip(".…!?) ")).strip()
    if not norm_core or norm_core == low_hw:
        return ""
    if norm_core.startswith("bax ") or norm_core in _NON_AZ_SINGLE_STUBS:
        return ""

    first = s[0]
    if first == "i":
        first_up = "İ"
    elif first == "ı":
        first_up = "I"
    elif first == "ə":
        first_up = "Ə"
    else:
        first_up = first.upper()
    s = first_up + s[1:]
    if not s.endswith((".", "…")):
        s = f"{s}."

    return truncate_on_word_boundary(s, max_chars=135)


def load_azwiktionary_glosses(bz2_path: Path) -> dict[str, str]:
    """Parse Azərbaycanca Vikilüğət XML dump and return {lemma_lower: clean_az_gloss}."""
    if not bz2_path.exists():
        return {}

    glosses: dict[str, str] = {}
    az_header_re = re.compile(
        r"==\s*\{\{\s*dil\s*\|\s*(?:az|Azərbaycan(?:\s+dili)?)\s*\}\}\s*==",
        re.IGNORECASE,
    )
    other_lang_re = re.compile(r"^==\s*\{\{\s*dil\s*\|", re.IGNORECASE)

    with bz2.open(bz2_path, "rb") as f:
        for _event, elem in ET.iterparse(f, events=("end",)):
            if not elem.tag.endswith("page"):
                continue
            ns_el = elem.find("./{*}ns")
            if ns_el is None or ns_el.text != "0":
                elem.clear()
                continue

            title_el = elem.find("./{*}title")
            text_el = elem.find("./{*}revision/{*}text")
            raw_title = sanitize_text((title_el.text or "").strip()) if title_el is not None else ""
            raw_text = (text_el.text or "") if text_el is not None else ""
            elem.clear()

            if not raw_title or raw_title != az_lower(raw_title):
                continue
            if not is_valid_scrabble_form(raw_title, min_len=2):
                continue
            if raw_title in glosses:
                continue

            m_az = az_header_re.search(raw_text)
            if m_az:
                section = raw_text[m_az.end() :]
            elif "{{Mənalar}}" in raw_text or "{{mənalar}}" in raw_text:
                section = raw_text
            else:
                continue

            for line in section.splitlines():
                stripped = line.strip()
                if other_lang_re.match(stripped) and not az_header_re.match(stripped):
                    break
                if stripped.startswith("===") and "Tərcümələr" in stripped:
                    break
                if stripped.startswith("#") and not stripped.startswith(("#*", "#:", "##")):
                    defn = clean_wikitext_definition(stripped.lstrip("#").strip(), raw_title)
                    if defn:
                        glosses[raw_title] = defn
                        break
                elif re.match(r"^[*:]\s*\[\d+\]\s*:?", stripped):
                    body = re.sub(r"^[*:]\s*\[\d+\]\s*:?\s*", "", stripped)
                    defn = clean_wikitext_definition(body, raw_title)
                    if defn:
                        glosses[raw_title] = defn
                        break

    return glosses
