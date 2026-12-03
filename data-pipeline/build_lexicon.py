"""Build the SözTaxtası Azerbaijani Scrabble lexicon and 100% Azerbaijani root-lemma metadata."""

from __future__ import annotations
from collections import Counter
import gzip
import json
from pathlib import Path
import re
import sys

THIS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(THIS_DIR))

from normalize_az import (
    AZ_LOWER_CHARS,
    AZ_VOWELS,
    az_lower,
    harmony_2way,
    harmony_4way,
    is_valid_scrabble_form,
    sanitize_text,
)
from overrides.curated_overrides import BLOCKED_ROOTS, CURATED_TWO_LETTER_WORDS
from parse_azwiktionary import load_azwiktionary_glosses, truncate_on_word_boundary

SOURCES_DIR = THIS_DIR / "sources"
OUT_DIR = THIS_DIR.parent / "public" / "dict"

POS_EN_TO_AZ = {
    "noun": "isim",
    "verb": "feil",
    "adj": "sifət",
    "adv": "zərf",
    "pron": "əvəzlik",
    "num": "say",
    "conj": "bağlayıcı",
    "particle": "ədat",
    "det": "əvəzlik",
    "postp": "qoşma",
    "intj": "nida",
}

DIC_FLAG_TO_POS = {
    "N": "isim",
    "O": "isim",
    "V": "feil",
    "E": "feil",
    "A": "sifət",
    "J": "sifət",
    "D": "zərf",
    "B": "zərf",
    "P": "əvəzlik",
    "R": "əvəzlik",
    "U": "say",
    "M": "say",
    "F": "bağlayıcı",
    "G": "bağlayıcı",
}

DISALLOWED_SENSE_TAGS = frozenset({
    "vulgar",
    "offensive",
    "derogatory",
    "misspelling",
    "obsolete",
    "archaic",
})

FORM_OF_GLOSS_PREFIXES = (
    "alternative ",
    "misspelling ",
    "archaic ",
    "obsolete ",
    "inflection of ",
    "plural of ",
    "nominative ",
    "accusative ",
    "dative ",
    "locative ",
    "ablative ",
    "genitive ",
    "definite ",
    "indefinite ",
    "first-person ",
    "second-person ",
    "third-person ",
    "singular ",
    "imperative of ",
    "past of ",
    "present of ",
    "future of ",
    "participle of ",
    "passive of ",
    "causative of ",
    "negative of ",
)

PRONOUN_PREFIX_RE = re.compile(r"^\([^)]+\)\s*")

VULGAR_PREFIXES = (
    "sik",
    "amcıq",
    "qəhbə",
    "götər",
    "bicbal",
    "ostur",
    "daşşaq",
)

# Irregular 2-letter Azerbaijani paradigms (water 'su', pronoun 'nə', 'bu', 'öz', verbs 'et', 'de', 'ye')
IRREGULAR_PARADIGMS: dict[str, tuple[str, list[str]]] = {
    "su": (
        "su",
        [
            "suyu", "suyun", "suya", "suda", "sudan", "sudur",
            "suyum", "suyumuz", "suyunuz", "suyunda", "suyundan", "suyuna", "suyunu",
            "sular", "suları", "suların", "sulara", "sularda", "sulardan",
            "sulu", "susuz", "suluq",
        ],
    ),
    "nə": (
        "nə",
        [
            "nəyi", "nəyin", "nəyə", "nədə", "nədən", "nədir",
            "nəyim", "nələr", "nələri", "nələrin", "nələrə", "nələrdə", "nələrdən",
        ],
    ),
    "bu": (
        "bu",
        [
            "bunu", "bunun", "buna", "bunda", "bundan", "budur",
            "bunlar", "bunları", "bunların", "bunlara", "bunlarda", "bunlardan",
        ],
    ),
    "öz": (
        "öz",
        [
            "özü", "özün", "özüm", "özümüz", "özünüz",
            "özünə", "özünü", "özündə", "özündən",
            "özləri", "özlərinə", "özlərini", "özlərində", "özlərindən",
        ],
    ),
    "et": (
        "etmək",
        [
            "etmək", "etməkdə", "etməkdən", "etməyə", "etməyi",
            "etmə", "etmədi", "etmədim", "etmədik", "etməyəcək",
            "etdi", "etdim", "etdin", "etdik", "etdilər",
            "etmiş", "etmişdir", "edib",
            "edir", "edirəm", "edirsən", "edirlər",
            "edəcək", "edən", "edənlər", "edər",
        ],
    ),
    "de": (
        "demək",
        [
            "demək", "deməkdə", "deməkdən", "deməyə", "deməyi",
            "demə", "demədi", "demədim", "demədik", "deməyəcək",
            "dedi", "dedim", "dedin", "dedik", "dedilər",
            "demiş", "demişdir", "deyib",
            "deyir", "deyirəm", "deyirsən", "deyirlər",
            "deyəcək", "deyən", "deyənlər", "deyər",
        ],
    ),
    "ye": (
        "yemək",
        [
            "yemək", "yeməkdə", "yeməkdən", "yeməyə", "yeməyi",
            "yemə", "yemədi", "yemədim", "yemədik", "yeməyəcək",
            "yedi", "yedim", "yedin", "yedik", "yedilər",
            "yemiş", "yemişdir", "yeyib",
            "yeyir", "yeyirəm", "yeyirsən", "yeyirlər",
            "yeyəcək", "yeyən", "yeyənlər", "yeyər",
        ],
    ),
}


def is_blocked(word: str) -> bool:
    if word in BLOCKED_ROOTS:
        return True
    for pref in VULGAR_PREFIXES:
        if word.startswith(pref):
            return True
    return False


def format_curated_az_gloss(raw: str) -> str:
    s = raw.strip()
    if not s:
        return ""
    first = s[0]
    first_up = "İ" if first == "i" else "I" if first == "ı" else "Ə" if first == "ə" else first.upper()
    s = first_up + s[1:]
    if not s.endswith((".", "…")):
        s = f"{s}."
    return truncate_on_word_boundary(s, 135)


def load_corpus_frequencies() -> tuple[Counter[str], Counter[str]]:
    lower_freq: Counter[str] = Counter()
    upper_freq: Counter[str] = Counter()
    for fname in ("aze_newscrawl_2013_300K-words.txt", "aze_wikipedia_2021_300K-words.txt"):
        fpath = SOURCES_DIR / fname
        with fpath.open(encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) < 3:
                    continue
                raw = sanitize_text(parts[1].strip())
                if not raw:
                    continue
                try:
                    cnt = int(parts[2])
                except ValueError:
                    continue
                low = az_lower(raw)
                if not is_valid_scrabble_form(low):
                    continue
                if raw == low:
                    lower_freq[low] += cnt
                else:
                    upper_freq[low] += cnt
    return lower_freq, upper_freq


def expand_nominal(stem: str, lower_freq: Counter[str]) -> set[str]:
    """Generate productive Azerbaijani noun/adjective inflections (plural, cases, possessives)."""
    if stem in ("su", "nə", "bu", "öz"):
        return set(IRREGULAR_PARADIGMS[stem][1])

    forms: set[str] = {stem}
    a2 = harmony_2way(stem)
    i4 = harmony_4way(stem)

    pl = f"l{a2}r"
    forms.add(f"{stem}{pl}")
    forms.add(f"{stem}d{a2}")
    forms.add(f"{stem}d{a2}n")
    forms.add(f"{stem}d{i4}r")
    forms.add(f"{stem}{pl}d{a2}")
    forms.add(f"{stem}{pl}d{a2}n")
    forms.add(f"{stem}{pl}{a2}")
    forms.add(f"{stem}{pl}{i4}")
    forms.add(f"{stem}{pl}{i4}n")
    forms.add(f"{stem}{pl}{i4}m")
    forms.add(f"{stem}{pl}{i4}nd{a2}")

    forms.add(f"{stem}l{i4}")
    forms.add(f"{stem}s{i4}z")
    forms.add(f"{stem}l{i4}q" if a2 == "a" else f"{stem}l{i4}k")

    ends_vowel = stem[-1] in AZ_VOWELS
    if ends_vowel:
        forms.add(f"{stem}y{a2}")
        forms.add(f"{stem}n{i4}")
        forms.add(f"{stem}n{i4}n")
        forms.add(f"{stem}s{i4}")
        forms.add(f"{stem}s{i4}nd{a2}")
        forms.add(f"{stem}s{i4}nd{a2}n")
        forms.add(f"{stem}s{i4}n{a2}")
        forms.add(f"{stem}s{i4}n{i4}")
        forms.add(f"{stem}m")
        forms.add(f"{stem}m{i4}z")
    else:
        prev_bases: list[str] = []
        if stem[-1] == "q":
            soft = f"{stem[:-1]}ğ"
            if stem.endswith(("lıq", "luq", "acaq", "cığıq")) or lower_freq[f"{soft}{i4}"] >= lower_freq[f"{stem}{i4}"]:
                prev_bases.append(soft)
            if lower_freq[f"{stem}{i4}"] > 0 and not stem.endswith(("lıq", "luq", "acaq")):
                prev_bases.append(stem)
        elif stem[-1] == "k":
            soft = f"{stem[:-1]}y"
            if stem.endswith(("lik", "lük", "əcək", "çilik", "cülük")) or lower_freq[f"{soft}{i4}"] > lower_freq[f"{stem}{i4}"]:
                prev_bases.append(soft)
            elif lower_freq[f"{stem}{i4}"] > 0:
                prev_bases.append(stem)
            else:
                prev_bases.append(soft if len(stem) >= 4 else stem)
        else:
            prev_bases.append(stem)

        for sb in prev_bases:
            forms.add(f"{sb}{a2}")
            forms.add(f"{sb}{i4}")
            forms.add(f"{sb}{i4}n")
            forms.add(f"{sb}{i4}m")
            forms.add(f"{sb}{i4}m{i4}z")
            forms.add(f"{sb}{i4}nd{a2}")
            forms.add(f"{sb}{i4}nd{a2}n")
            forms.add(f"{sb}{i4}n{a2}")
            forms.add(f"{sb}{i4}n{i4}")

    return {f for f in forms if is_valid_scrabble_form(f, min_len=3) and not is_blocked(f)}


def expand_verb_stem(stem: str) -> set[str]:
    """Generate standard Azerbaijani verb inflections from an imperative verb stem."""
    if stem in ("et", "de", "ye"):
        return set(IRREGULAR_PARADIGMS[stem][1])

    forms: set[str] = set()
    if len(stem) >= 3:
        forms.add(stem)
    a2 = harmony_2way(stem)
    i4 = harmony_4way(stem)
    ends_vowel = stem[-1] in AZ_VOWELS

    inf = f"{stem}m{a2}q" if a2 == "a" else f"{stem}m{a2}k"
    inf_soft = f"{stem}m{a2}ğ" if a2 == "a" else f"{stem}m{a2}y"
    forms.add(inf)
    forms.add(f"{inf}d{a2}")
    forms.add(f"{inf}d{a2}n")
    forms.add(f"{inf_soft}{a2}")
    forms.add(f"{inf_soft}{i4}")

    forms.add(f"{stem}m{a2}")
    forms.add(f"{stem}m{a2}d{i4}")
    forms.add(f"{stem}m{a2}d{i4}m")
    forms.add(f"{stem}m{a2}d{i4}q" if a2 == "a" else f"{stem}m{a2}d{i4}k")
    forms.add(f"{stem}m{a2}y{a2}c{a2}q" if a2 == "a" else f"{stem}m{a2}y{a2}c{a2}k")

    forms.add(f"{stem}d{i4}")
    forms.add(f"{stem}d{i4}m")
    forms.add(f"{stem}d{i4}n")
    forms.add(f"{stem}d{i4}q" if a2 == "a" else f"{stem}d{i4}k")
    forms.add(f"{stem}d{i4}l{a2}r")

    forms.add(f"{stem}m{i4}ş")
    forms.add(f"{stem}m{i4}şd{i4}r")
    buf_y = "y" if ends_vowel else ""
    forms.add(f"{stem}{buf_y}{i4}b")

    if ends_vowel:
        forms.add(f"{stem}y{i4}r")
        forms.add(f"{stem}y{i4}r{a2}m")
        forms.add(f"{stem}y{i4}rs{a2}n")
        forms.add(f"{stem}y{i4}rl{a2}r")
    else:
        forms.add(f"{stem}{i4}r")
        forms.add(f"{stem}{i4}r{a2}m")
        forms.add(f"{stem}{i4}rs{a2}n")
        forms.add(f"{stem}{i4}rl{a2}r")

    fut = f"{stem}{buf_y}{a2}c{a2}q" if a2 == "a" else f"{stem}{buf_y}{a2}c{a2}k"
    forms.add(fut)
    forms.add(f"{stem}{buf_y}{a2}n")
    forms.add(f"{stem}{buf_y}{a2}nl{a2}r")
    if not ends_vowel:
        forms.add(f"{stem}{a2}r")

    return {f for f in forms if is_valid_scrabble_form(f, min_len=3) and not is_blocked(f)}


def predict_root_greedy_ts(low: str, lemma_keys: set[str]) -> str:
    """Exact mirror of AzDictionary.explainWord's greedy prefix/softening lookup."""
    if low in lemma_keys:
        return low
    for length in range(len(low) - 1, 1, -1):
        pref = low[:length]
        if pref in lemma_keys:
            return pref
        if pref.endswith("ğ"):
            hard_q = f"{pref[:-1]}q"
            if hard_q in lemma_keys:
                return hard_q
        if pref.endswith("y"):
            hard_k = f"{pref[:-1]}k"
            if hard_k in lemma_keys:
                return hard_k
        inf_back = f"{pref}maq"
        if inf_back in lemma_keys:
            return inf_back
        inf_front = f"{pref}mək"
        if inf_front in lemma_keys:
            return inf_front
    return low


def main() -> None:
    print("1/6 Loading Leipzig 600K sentence corpus frequencies...")
    lower_freq, upper_freq = load_corpus_frequencies()
    print(f"    Loaded {len(lower_freq):,} lowercase types from Leipzig corpora.")

    print("2/6 Parsing native Azerbaijani definitions from Azərbaycanca Vikilüğət...")
    az_glosses = load_azwiktionary_glosses(SOURCES_DIR / "azwiktionary.xml.bz2")
    print(f"    Extracted {len(az_glosses):,} pure Azerbaijani definitions.")

    lemmas: dict[str, tuple[str, str]] = {}      # lemma -> (pos_az, gloss_az)
    word_to_root: dict[str, str] = {}            # surface_word -> root_lemma
    kaikki_expanded_lemmas: set[str] = set()
    deferred_form_of: list[tuple[str, str]] = []

    # Seed curated 2-letter words AND expand their nominal + verbal paradigms (Fixes BUG-01)
    for w2, (pos_az, curated_gloss) in CURATED_TWO_LETTER_WORDS.items():
        gloss_az = az_glosses.get(w2) or format_curated_az_gloss(curated_gloss)
        lemmas[w2] = (pos_az, gloss_az)
        word_to_root[w2] = w2

        if w2 in IRREGULAR_PARADIGMS:
            target_root, irreg_forms = IRREGULAR_PARADIGMS[w2]
            if target_root != w2:
                lemmas.setdefault(target_root, ("feil", az_glosses.get(target_root, "")))
            for f_irr in irreg_forms:
                if is_valid_scrabble_form(f_irr, min_len=3) and not is_blocked(f_irr):
                    word_to_root.setdefault(f_irr, target_root)

        pos_parts = set(pos_az.split("/"))
        if pos_parts & {"isim", "sifət", "say"} and w2 not in ("su", "nə", "bu", "öz"):
            for nf in expand_nominal(w2, lower_freq):
                if lower_freq[nf] >= 1 or len(nf) <= len(w2) + 4:
                    word_to_root.setdefault(nf, w2)

        if "feil" in pos_parts and w2 not in ("et", "de", "ye"):
            a2 = harmony_2way(w2)
            inf_lemma = f"{w2}maq" if a2 == "a" else f"{w2}mək"
            lemmas.setdefault(inf_lemma, ("feil", az_glosses.get(inf_lemma, "")))
            for vf in expand_verb_stem(w2):
                if lower_freq[vf] >= 1 or len(vf) <= len(w2) + 4:
                    word_to_root.setdefault(vf, inf_lemma)

    print(f"    2-letter stems + inflections seeded: {len(word_to_root):,} surface forms.")

    print("3/6 Parsing Kaikki Wiktionary Azerbaijani POS & inflection tables (stripping form-of & English)...")
    with gzip.open(SOURCES_DIR / "kaikki-az.jsonl.gz", "rt", encoding="utf-8") as f:
        for line in f:
            obj = json.loads(line)
            pos = obj.get("pos", "")
            if pos not in POS_EN_TO_AZ:
                continue
            raw_word = sanitize_text(obj.get("word", "").strip())
            if not raw_word or raw_word != az_lower(raw_word):
                continue
            if len(raw_word) == 2 and raw_word not in CURATED_TWO_LETTER_WORDS:
                continue
            if not is_valid_scrabble_form(raw_word, min_len=2) or is_blocked(raw_word):
                continue

            senses = obj.get("senses") or []
            has_true_lemma_sense = False
            form_of_base: str | None = None

            for s in senses:
                tags = set(s.get("tags") or ())
                if tags & DISALLOWED_SENSE_TAGS:
                    continue

                if "form-of" in tags or "alt-of" in tags or s.get("form_of") or s.get("alt_of"):
                    fo_list = s.get("form_of") or s.get("alt_of") or []
                    if fo_list and isinstance(fo_list[0], dict):
                        cand = sanitize_text(fo_list[0].get("word", "").strip())
                        if cand and cand == az_lower(cand) and is_valid_scrabble_form(cand, min_len=2):
                            form_of_base = cand
                    continue

                glosses = s.get("glosses") or []
                if not glosses:
                    continue
                g_low = glosses[0].strip().lower()
                if g_low.startswith(FORM_OF_GLOSS_PREFIXES):
                    continue
                has_true_lemma_sense = True
                break

            if not has_true_lemma_sense:
                if form_of_base and len(raw_word) >= 3 and not is_blocked(form_of_base):
                    deferred_form_of.append((raw_word, form_of_base))
                continue

            if pos == "intj" and len(raw_word) >= 3 and lower_freq[raw_word] < 5:
                continue

            pos_az = POS_EN_TO_AZ[pos]
            if raw_word not in lemmas:
                lemmas[raw_word] = (pos_az, az_glosses.get(raw_word, ""))
            elif not lemmas[raw_word][1] and raw_word in az_glosses:
                lemmas[raw_word] = (lemmas[raw_word][0], az_glosses[raw_word])

            word_to_root.setdefault(raw_word, raw_word)

            forms = obj.get("forms") or []
            extracted_count = 0
            for fm in forms:
                ftags = set(fm.get("tags") or ())
                if ftags & {
                    "table-tags", "inflection-template", "class",
                    "archaic", "obsolete", "dialectal", "interrogative",
                }:
                    continue
                fstr = PRONOUN_PREFIX_RE.sub("", sanitize_text(fm.get("form", "").strip()))
                if not fstr or fstr != az_lower(fstr):
                    continue
                if not is_valid_scrabble_form(fstr, min_len=3) or is_blocked(fstr):
                    continue
                if len(raw_word) >= 3 and not fstr.startswith(raw_word[:2]) and lower_freq[fstr] < 5:
                    continue
                if lower_freq[fstr] == 0 and len(fstr) > len(raw_word) + 4:
                    continue
                word_to_root.setdefault(fstr, raw_word)
                extracted_count += 1

            if extracted_count >= 4:
                kaikki_expanded_lemmas.add(raw_word)

    print(f"    Verified lemmas: {len(lemmas):,}, surface forms so far: {len(word_to_root):,}")

    print("4/6 Expanding Mozilla az.dic (42,936 roots) with vowel-harmony & softening rules...")
    # Pre-scan az.dic singular stems so plural entries like 'abidlər' map to 'abid' instead of becoming separate lemmas
    az_dic_entries: list[tuple[str, str]] = []
    az_dic_nominal_stems: set[str] = set()
    with (SOURCES_DIR / "az.dic").open(encoding="utf-8") as f:
        next(f)
        for line in f:
            raw = line.strip()
            if not raw:
                continue
            stem_raw, flags = raw.split("/", 1) if "/" in raw else (raw, "")
            stem_clean = sanitize_text(stem_raw)
            if stem_clean != az_lower(stem_clean):
                continue
            if not is_valid_scrabble_form(stem_clean, min_len=2) or is_blocked(stem_clean):
                continue
            if len(stem_clean) == 2 and stem_clean not in CURATED_TWO_LETTER_WORDS:
                continue
            az_dic_entries.append((stem_clean, flags))
            if flags[:1] in ("N", "O", "A", "J"):
                az_dic_nominal_stems.add(stem_clean)

    for stem_clean, flags in az_dic_entries:
        if len(stem_clean) == 2:
            continue
        if stem_clean not in lemmas and upper_freq[stem_clean] > 15 and lower_freq[stem_clean] * 10 < upper_freq[stem_clean]:
            continue

        primary_flag = flags[0] if flags else ""
        pos_az = DIC_FLAG_TO_POS.get(primary_flag, "söz")

        # Collapse duplicate plural headwords in az.dic (e.g. abidlər -> abid)
        if (
            primary_flag in ("N", "O")
            and len(stem_clean) >= 6
            and stem_clean.endswith(("lar", "lər"))
            and (stem_clean[:-3] in lemmas or stem_clean[:-3] in az_dic_nominal_stems)
        ):
            base_sg = stem_clean[:-3]
            lemmas.setdefault(base_sg, (pos_az, az_glosses.get(base_sg, "")))
            word_to_root.setdefault(stem_clean, base_sg)
            continue

        if primary_flag in ("V", "E"):
            a2 = harmony_2way(stem_clean)
            inf_lemma = f"{stem_clean}maq" if a2 == "a" else f"{stem_clean}mək"
            if is_valid_scrabble_form(inf_lemma, min_len=3):
                lemmas.setdefault(inf_lemma, ("feil", az_glosses.get(inf_lemma, "")))
                root_key = inf_lemma
            else:
                lemmas.setdefault(stem_clean, ("feil", az_glosses.get(stem_clean, "")))
                root_key = stem_clean
            for vf in expand_verb_stem(stem_clean):
                if vf == stem_clean or vf == root_key or lower_freq[vf] >= 1 or len(vf) <= len(stem_clean) + 3:
                    word_to_root.setdefault(vf, root_key)
        elif primary_flag in ("N", "O", "A", "J"):
            lemmas.setdefault(stem_clean, (pos_az, az_glosses.get(stem_clean, "")))
            word_to_root.setdefault(stem_clean, stem_clean)
            if stem_clean not in kaikki_expanded_lemmas:
                for nf in expand_nominal(stem_clean, lower_freq):
                    if lower_freq[nf] >= 1 or len(nf) <= len(stem_clean) + 3:
                        word_to_root.setdefault(nf, stem_clean)
        else:
            lemmas.setdefault(stem_clean, (pos_az, az_glosses.get(stem_clean, "")))
            word_to_root.setdefault(stem_clean, stem_clean)

    # Expand remaining verified nominal lemmas
    for lem, (pos_az, _) in list(lemmas.items()):
        if len(lem) >= 3 and ("isim" in pos_az or "sifət" in pos_az) and lem not in kaikki_expanded_lemmas:
            for nf in expand_nominal(lem, lower_freq):
                if lower_freq[nf] >= 1 or len(nf) <= len(lem) + 3:
                    word_to_root.setdefault(nf, lem)

    # Apply deferred Kaikki form-of mappings when their base exists in lemmas
    for surf, base_cand in deferred_form_of:
        if base_cand in lemmas and surf not in lemmas:
            word_to_root.setdefault(surf, base_cand)

    # Ensure every lemma with an azwiktionary gloss gets it populated
    for lem in list(lemmas.keys()):
        pos_az, cur_g = lemmas[lem]
        if not cur_g and lem in az_glosses:
            lemmas[lem] = (pos_az, az_glosses[lem])

    total_words = len(word_to_root)
    gloss_populated = sum(1 for _, (_, g) in lemmas.items() if g)
    print(f"    Total validated surface words: {total_words:,} across {len(lemmas):,} lemmas ({gloss_populated:,} with native AZ glosses).")

    print("5/6 Assigning AI tiers & computing exact collision-free root resolver map...")
    az_char_rank = {ch: idx for idx, ch in enumerate(AZ_LOWER_CHARS)}
    sorted_words = sorted(word_to_root.keys(), key=lambda w: tuple(az_char_rank[c] for c in w))
    lemma_key_set = set(lemmas.keys())

    tier_counts = Counter()
    encoded_lines: list[str] = []
    prev = ""
    irregular_roots: dict[str, str] = {}

    for w in sorted_words:
        freq = lower_freq[w]
        root = word_to_root[w]
        root_freq = lower_freq[root]
        if len(w) == 2 or freq >= 25 or (w == root and root_freq >= 10 and len(w) <= 8):
            tier = "1"
        elif freq >= 2 or (w == root and root_freq >= 1) or root_freq >= 30:
            tier = "2"
        else:
            tier = "3"
        tier_counts[tier] += 1

        shared = 0
        max_sh = min(len(prev), len(w), 15)
        while shared < max_sh and prev[shared] == w[shared]:
            shared += 1
        encoded_lines.append(f"{shared:x}{tier}{w[shared:]}")
        prev = w

        # Exact simulation of AzDictionary.explainWord: store override whenever greedy lookup differs!
        if predict_root_greedy_ts(w, lemma_key_set) != root:
            irregular_roots[w] = root

    print(f"    Tier breakdown -> Tier 1 (Asan): {tier_counts['1']:,}, Tier 2 (Orta): +{tier_counts['2']:,}, Tier 3 (Çətin): +{tier_counts['3']:,}")
    print(f"    Exact root overrides stored (irregulars + prefix collisions): {len(irregular_roots):,}")

    print("6/6 Writing compiled dictionary artifacts to public/dict/...")
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    lexicon_payload = {
        "version": 2,
        "wordCount": total_words,
        "lemmaCount": len(lemmas),
        "tierCounts": dict(tier_counts),
        "words": "\n".join(encoded_lines),
    }
    lexicon_path = OUT_DIR / "lexicon.json"
    lexicon_path.write_text(
        json.dumps(lexicon_payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    lemma_meta = {
        lem: f"{pos_az}|{gloss}" if gloss else pos_az
        for lem, (pos_az, gloss) in sorted(lemmas.items())
    }
    meta_payload = {
        "lemmas": lemma_meta,
        "irregularRoots": irregular_roots,
    }
    meta_path = OUT_DIR / "lemmas.json"
    meta_path.write_text(
        json.dumps(meta_payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    print(f"    Wrote {lexicon_path} ({lexicon_path.stat().st_size / 1024 / 1024:.2f} MB)")
    print(f"    Wrote {meta_path} ({meta_path.stat().st_size / 1024 / 1024:.2f} MB)")


if __name__ == "__main__":
    main()
