"""Build the SözTaxtası Azerbaijani Scrabble lexicon and root-lemma metadata."""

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

PRONOUN_PREFIX_RE = re.compile(r"^\([^)]+\)\s*")

# Vulgar stem prefixes that must never be expanded or admitted
VULGAR_PREFIXES = (
    "sik",
    "amcıq",
    "qəhbə",
    "götər",
    "bicbal",
    "ostur",
    "daşşaq",
)


def is_blocked(word: str) -> bool:
    if word in BLOCKED_ROOTS:
        return True
    for pref in VULGAR_PREFIXES:
        if word.startswith(pref):
            return True
    return False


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


def expand_nominal(stem: str, lower_freq: Counter[str], explicit_only_vowel_k_q: bool = True) -> set[str]:
    """Generate productive Azerbaijani noun/adjective inflections (plural, cases, possessives)."""
    forms: set[str] = {stem}
    a2 = harmony_2way(stem)  # 'a' or 'ə'
    i4 = harmony_4way(stem)  # 'ı', 'i', 'u', 'ü'

    # 1. Consonant-initial suffixes (never alter stem final consonant)
    pl = f"l{a2}r"  # lar / lər
    forms.add(f"{stem}{pl}")
    forms.add(f"{stem}d{a2}")       # locative: -da / -də
    forms.add(f"{stem}d{a2}n")      # ablative: -dan / -dən
    forms.add(f"{stem}d{i4}r")      # copula: -dır / -dir / -dur / -dür
    forms.add(f"{stem}{pl}d{a2}")   # -larda / -lərdə
    forms.add(f"{stem}{pl}d{a2}n")  # -lardan / -lərdən
    forms.add(f"{stem}{pl}{a2}")    # -lara / -lərə
    forms.add(f"{stem}{pl}{i4}")    # -ları / -ləri
    forms.add(f"{stem}{pl}{i4}n")   # -ların / -lərin
    forms.add(f"{stem}{pl}{i4}m")   # -larım / -lərim
    forms.add(f"{stem}{pl}{i4}nd{a2}")  # -larında / -lərində

    # Productive derivational suffixes (-lı/-li/-lu/-lü, -sız/-siz/-suz/-süz, -lıq/-lik/-luq/-lük)
    forms.add(f"{stem}l{i4}")
    forms.add(f"{stem}s{i4}z")
    forms.add(f"{stem}l{i4}q" if a2 == "a" else f"{stem}l{i4}k")

    # 2. Vowel-initial suffixes (dative, accusative, genitive, 3sg/1sg/1pl possessive)
    ends_vowel = stem[-1] in AZ_VOWELS
    if ends_vowel:
        forms.add(f"{stem}y{a2}")       # halqaya, məktəbə -> ailəyə
        forms.add(f"{stem}n{i4}")       # halqanı, ailəni
        forms.add(f"{stem}n{i4}n")      # halqanın, ailənin
        forms.add(f"{stem}s{i4}")       # halqası, ailəsi
        forms.add(f"{stem}s{i4}nd{a2}") # ailəsində
        forms.add(f"{stem}s{i4}nd{a2}n")# ailəsindən
        forms.add(f"{stem}s{i4}n{a2}")  # ailəsinə
        forms.add(f"{stem}s{i4}n{i4}")  # ailəsini
        forms.add(f"{stem}m")           # ailəm
        forms.add(f"{stem}m{i4}z")      # ailəmiz
    else:
        # Determine stem base before vowel suffix (handle k->y and q->ğ softening accurately)
        prev_bases: list[str] = []
        if stem[-1] == "q":
            soft = f"{stem[:-1]}ğ"
            # Native/productive -lıq/-luq/-acaq always soften; otherwise consult corpus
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
                # Default native front-vowel polysyllabic -k softens to -y
                prev_bases.append(soft if len(stem) >= 4 else stem)
        else:
            prev_bases.append(stem)

        for sb in prev_bases:
            forms.add(f"{sb}{a2}")          # dative: kitaba, çörəyə, otağa
            forms.add(f"{sb}{i4}")          # accusative / 3sg poss: kitabı, çörəyi, otağı
            forms.add(f"{sb}{i4}n")         # genitive: kitabın, çörəyin
            forms.add(f"{sb}{i4}m")         # 1sg poss: kitabım, çörəyim
            forms.add(f"{sb}{i4}m{i4}z")    # 1pl poss: kitabımız
            forms.add(f"{sb}{i4}nd{a2}")    # kitabında
            forms.add(f"{sb}{i4}nd{a2}n")   # kitabından
            forms.add(f"{sb}{i4}n{a2}")     # kitabına
            forms.add(f"{sb}{i4}n{i4}")     # kitabını

    return {f for f in forms if is_valid_scrabble_form(f, min_len=3) and not is_blocked(f)}


def expand_verb_stem(stem: str) -> set[str]:
    """Generate standard Azerbaijani verb inflections from an imperative verb stem."""
    forms: set[str] = set()
    if len(stem) >= 3:
        forms.add(stem)
    a2 = harmony_2way(stem)  # 'a' or 'ə'
    i4 = harmony_4way(stem)  # 'ı', 'i', 'u', 'ü'
    ends_vowel = stem[-1] in AZ_VOWELS

    # Infinitive (-maq / -mək) and verbal noun cases
    inf = f"{stem}m{a2}q" if a2 == "a" else f"{stem}m{a2}k"
    inf_soft = f"{stem}m{a2}ğ" if a2 == "a" else f"{stem}m{a2}y"
    forms.add(inf)
    forms.add(f"{inf}d{a2}")
    forms.add(f"{inf}d{a2}n")
    forms.add(f"{inf_soft}{a2}")
    forms.add(f"{inf_soft}{i4}")

    # Negation + infinitive / past / future
    forms.add(f"{stem}m{a2}")
    forms.add(f"{stem}m{a2}d{i4}")
    forms.add(f"{stem}m{a2}d{i4}m")
    forms.add(f"{stem}m{a2}d{i4}q" if a2 == "a" else f"{stem}m{a2}d{i4}k")
    forms.add(f"{stem}m{a2}y{a2}c{a2}q" if a2 == "a" else f"{stem}m{a2}y{a2}c{a2}k")

    # Simple past (-dı/-di/-du/-dü)
    forms.add(f"{stem}d{i4}")
    forms.add(f"{stem}d{i4}m")
    forms.add(f"{stem}d{i4}n")
    forms.add(f"{stem}d{i4}q" if a2 == "a" else f"{stem}d{i4}k")
    forms.add(f"{stem}d{i4}l{a2}r")

    # Perfect / participle (-mış/-miş/-muş/-müş, -ıb/-ib/-ub/-üb)
    forms.add(f"{stem}m{i4}ş")
    forms.add(f"{stem}m{i4}şd{i4}r")
    buf_y = "y" if ends_vowel else ""
    forms.add(f"{stem}{buf_y}{i4}b")

    # Present progressive (-ır/-ir/-ur/-ür; vowel-final stem drops final vowel before -ır!)
    if ends_vowel:
        # e.g., işlə -> işləyir! Wait: in Azerbaijani, vowel-final stems take buffer 'y' before -ır/-ir/-ur/-ür:
        # işlə -> işləyir, oxu -> oxuyur, başla -> başlayır!
        pres_i = harmony_4way(stem)
        forms.add(f"{stem}y{pres_i}r")
        forms.add(f"{stem}y{pres_i}r{a2}m")
        forms.add(f"{stem}y{pres_i}rs{a2}n")
        forms.add(f"{stem}y{pres_i}rl{a2}r")
    else:
        forms.add(f"{stem}{i4}r")
        forms.add(f"{stem}{i4}r{a2}m")
        forms.add(f"{stem}{i4}rs{a2}n")
        forms.add(f"{stem}{i4}rl{a2}r")

    # Definite future (-acaq/-əcək, buffer y after vowel) & participle (-an/-ən)
    fut = f"{stem}{buf_y}{a2}c{a2}q" if a2 == "a" else f"{stem}{buf_y}{a2}c{a2}k"
    forms.add(fut)
    forms.add(f"{stem}{buf_y}{a2}n")     # baxan, gələn, oxuyan, işləyən
    forms.add(f"{stem}{buf_y}{a2}nl{a2}r")
    if not ends_vowel:
        forms.add(f"{stem}{a2}r")        # aorist: baxar, gələr

    return {f for f in forms if is_valid_scrabble_form(f, min_len=3) and not is_blocked(f)}


def main() -> None:
    print("1/5 Loading Leipzig 600K sentence corpus frequencies...")
    lower_freq, upper_freq = load_corpus_frequencies()
    print(f"    Loaded {len(lower_freq):,} lowercase types from Leipzig corpora.")

    lemmas: dict[str, tuple[str, str]] = {}      # lemma -> (pos_az, gloss)
    word_to_root: dict[str, str] = {}            # surface_word -> root_lemma
    kaikki_expanded_lemmas: set[str] = set()

    # Seed curated 2-letter words first
    for w2, (pos_az, gloss) in CURATED_TWO_LETTER_WORDS.items():
        lemmas[w2] = (pos_az, gloss)
        word_to_root[w2] = w2

    print("2/5 Parsing Kaikki Wiktionary Azerbaijani entries & inflection tables...")
    with gzip.open(SOURCES_DIR / "kaikki-az.jsonl.gz", "rt", encoding="utf-8") as f:
        for line in f:
            obj = json.loads(line)
            pos = obj.get("pos", "")
            if pos not in POS_EN_TO_AZ:
                continue
            raw_word = sanitize_text(obj.get("word", "").strip())
            # Reject capitalized entries (proper nouns) and multi-word/hyphenated lemmas
            if not raw_word or raw_word != az_lower(raw_word):
                continue
            if len(raw_word) == 2:
                continue  # 2-letter words are strictly governed by CURATED_TWO_LETTER_WORDS
            if not is_valid_scrabble_form(raw_word, min_len=3) or is_blocked(raw_word):
                continue

            # Check sense tags
            senses = obj.get("senses") or []
            valid_gloss = None
            for s in senses:
                tags = set(s.get("tags") or ())
                if tags & DISALLOWED_SENSE_TAGS:
                    continue
                glosses = s.get("glosses") or []
                if glosses:
                    g = glosses[0].strip()
                    if not g.lower().startswith(("alternative ", "misspelling ", "archaic ", "obsolete ")):
                        valid_gloss = g
                        break
            if valid_gloss is None:
                continue

            # Interjections require real corpus attestation
            if pos == "intj" and lower_freq[raw_word] < 5:
                continue

            pos_az = POS_EN_TO_AZ[pos]
            if raw_word not in lemmas:
                lemmas[raw_word] = (pos_az, valid_gloss[:110])
            word_to_root.setdefault(raw_word, raw_word)

            # Extract explicit single-word inflections from Wiktionary table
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
                # Guard against classical broken plurals (e.g. kitab -> kütüb)
                if not fstr.startswith(raw_word[:2]) and lower_freq[fstr] < 5:
                    continue
                # Keep forms that are either attested in real Azerbaijani text or short core inflections
                if lower_freq[fstr] == 0 and len(fstr) > len(raw_word) + 4:
                    continue
                word_to_root.setdefault(fstr, raw_word)
                extracted_count += 1

            if extracted_count >= 4:
                kaikki_expanded_lemmas.add(raw_word)

    print(f"    Kaikki lemmas: {len(lemmas):,}, surface forms so far: {len(word_to_root):,}")

    print("3/5 Expanding Mozilla az.dic (42,936 roots) with vowel-harmony & softening rules...")
    with (SOURCES_DIR / "az.dic").open(encoding="utf-8") as f:
        next(f)  # skip count header
        for line in f:
            raw = line.strip()
            if not raw:
                continue
            if "/" in raw:
                stem_raw, flags = raw.split("/", 1)
            else:
                stem_raw, flags = raw, ""
            stem_clean = sanitize_text(stem_raw)
            if stem_clean != az_lower(stem_clean):
                continue
            if len(stem_clean) == 2:
                continue
            if not is_valid_scrabble_form(stem_clean, min_len=3) or is_blocked(stem_clean):
                continue

            if stem_clean not in lemmas and upper_freq[stem_clean] > 15 and lower_freq[stem_clean] * 10 < upper_freq[stem_clean]:
                continue

            primary_flag = flags[0] if flags else ""
            pos_az = DIC_FLAG_TO_POS.get(primary_flag, "söz")

            if primary_flag in ("V", "E"):
                a2 = harmony_2way(stem_clean)
                inf_lemma = f"{stem_clean}maq" if a2 == "a" else f"{stem_clean}mək"
                if is_valid_scrabble_form(inf_lemma, min_len=3):
                    lemmas.setdefault(inf_lemma, ("feil", ""))
                    root_key = inf_lemma
                else:
                    lemmas.setdefault(stem_clean, ("feil", ""))
                    root_key = stem_clean
                for vf in expand_verb_stem(stem_clean):
                    if vf == stem_clean or vf == root_key or lower_freq[vf] >= 1 or len(vf) <= len(stem_clean) + 3:
                        word_to_root.setdefault(vf, root_key)
            elif primary_flag in ("N", "O", "A", "J"):
                lemmas.setdefault(stem_clean, (pos_az, ""))
                word_to_root.setdefault(stem_clean, stem_clean)
                if stem_clean not in kaikki_expanded_lemmas:
                    for nf in expand_nominal(stem_clean, lower_freq):
                        # Always allow core plural & cases (-lar/-lər, -da/-də, -dan/-dən, dative/acc/gen)
                        # and corpus-attested longer stacked forms
                        if lower_freq[nf] >= 1 or len(nf) <= len(stem_clean) + 3:
                            word_to_root.setdefault(nf, stem_clean)
            else:
                lemmas.setdefault(stem_clean, (pos_az, ""))
                word_to_root.setdefault(stem_clean, stem_clean)

    for lem, (pos_az, _) in list(lemmas.items()):
        if len(lem) >= 3 and pos_az in ("isim", "sifət") and lem not in kaikki_expanded_lemmas:
            for nf in expand_nominal(lem, lower_freq):
                if lower_freq[nf] >= 1 or len(nf) <= len(lem) + 3:
                    word_to_root.setdefault(nf, lem)

    total_words = len(word_to_root)
    print(f"    Total validated Azerbaijani surface words: {total_words:,} across {len(lemmas):,} lemmas.")

    print("4/5 Assigning AI vocabulary difficulty tiers (1=Asan, 2=Orta, 3=Çətin)...")
    az_char_rank = {ch: idx for idx, ch in enumerate(AZ_LOWER_CHARS)}
    sorted_words = sorted(word_to_root.keys(), key=lambda w: tuple(az_char_rank[c] for c in w))
    tier_counts = Counter()
    encoded_lines: list[str] = []
    prev = ""
    irregular_roots: dict[str, str] = {}

    def can_resolve_regularly(surface: str, target_root: str) -> bool:
        if surface == target_root or surface.startswith(target_root):
            return True
        # Verb infinitive lemma (e.g. gəldi -> stem 'gəl' + 'mək' == 'gəlmək')
        if target_root.endswith(("maq", "mək")) and surface.startswith(target_root[:-3]):
            return True
        # Final q->ğ or k->y softening (e.g. otağa -> otaq, çörəyim -> çörək)
        if target_root.endswith("q") and surface.startswith(f"{target_root[:-1]}ğ"):
            return True
        if target_root.endswith("k") and surface.startswith(f"{target_root[:-1]}y"):
            return True
        return False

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

        if not can_resolve_regularly(w, root):
            irregular_roots[w] = root

    print(f"    Tier breakdown -> Tier 1 (Asan): {tier_counts['1']:,}, Tier 2 (Orta): +{tier_counts['2']:,}, Tier 3 (Çətin): +{tier_counts['3']:,}")
    print(f"    True irregular stem entries (vowel elision etc.): {len(irregular_roots):,}")

    print("5/5 Writing compiled dictionary artifacts to public/dict/...")
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    lexicon_payload = {
        "version": 1,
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
