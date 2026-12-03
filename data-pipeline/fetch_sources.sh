#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/sources"
mkdir -p "$DIR"

echo "Downloading Mozilla Azerbaijani Hunspell dictionary..."
curl -sL https://raw.githubusercontent.com/mozillaz/spellchecker/master/dictionaries/az.dic -o "$DIR/az.dic"
curl -sL https://raw.githubusercontent.com/mozillaz/spellchecker/master/dictionaries/az.aff -o "$DIR/az.aff"

echo "Downloading Kaikki / Wiktionary Azerbaijani inflection tables..."
curl -sL https://kaikki.org/dictionary/Azerbaijani/kaikki.org-dictionary-Azerbaijani.jsonl.gz -o "$DIR/kaikki-az.jsonl.gz"

echo "Downloading Azərbaycanca Vikilüğət (native Azerbaijani definitions)..."
curl -sL https://dumps.wikimedia.org/azwiktionary/latest/azwiktionary-latest-pages-articles.xml.bz2 -o "$DIR/azwiktionary.xml.bz2"

echo "Downloading & extracting Leipzig 600K Azerbaijani word frequency tables..."
curl -sL https://downloads.wortschatz-leipzig.de/corpora/aze_wikipedia_2021_300K.tar.gz | tar -xz -C "$DIR" --wildcards '*-words.txt' --strip-components=1
curl -sL https://downloads.wortschatz-leipzig.de/corpora/aze_newscrawl_2013_300K.tar.gz | tar -xz -C "$DIR" --wildcards '*-words.txt' --strip-components=1

echo "Done! Run 'npm run build:lexicon' to recompile public/dict/."
