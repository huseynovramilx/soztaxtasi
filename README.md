# SözTaxtası — Azərbaycan Dilində Söz Oyunu

**Canlı Oyun (GitHub Pages):** [https://huseynovramilx.github.io/soztaxtasi/](https://huseynovramilx.github.io/soztaxtasi/)

**SözTaxtası** — 32 hərfli Azərbaycan əlifbası və 104 daş paylanması ilə hazırlanmış müasir, oflayn işləyə bilən (PWA) Scrabble tipli söz oyunudur.

## Xüsusiyyətlər

- **32 Hərfli Azərbaycan Əlifbası və Dəqiq Unicode Emalı**: `i` ↔ `İ`, `ı` ↔ `I`, `ə` ↔ `Ə` hərf çevrilməsi və kiril oxşarlarının avtomatik təmizlənməsi.
- **710,000+ Söz Forması və 37,000+ Kök Söz**: Açıq mənbəli Azərbaycan orfoqrafiya/Hunspell, Vikilüğət və Wiktionary bazalarından ahəng qanunu, samit yumşalması (`k → y`, `q → ğ`) və sait düşməsi (`isim → ismi`, `oğul → oğlu`) qaydaları ilə tərtib edilmiş lüğət.
- **Canlı Söz və Xal Yoxlaması**: *Oyna* düyməsini basmazdan əvvəl taxtaya düzülən sözlərin lüğətdə olub-olmadığı və qazanılacaq xal dərhal göstərilir.
- **3 Çətinlik Səviyyəli Süni İntellekt (Web Worker)**: **Asan**, **Orta** və **Çətin** bot rejimləri, həmçinin **İpucu** və **2 Oyunçu (Eyni cihazda)** rejimi.
- **Tam Statik və Oflayn PWA**: Heç bir server tələb etmir; oyun gedişatı və statistika `IndexedDB` üzərində saxlanılır.

## Lokal İşə Salma

```bash
npm install
npm run dev
```

Testləri və istehsalat (production) yığımını yoxlamaq üçün:

```bash
npm test
npm run build
```

Lüğəti xam açıq mənbələrdən yenidən qurmaq üçün:

```bash
bash data-pipeline/fetch_sources.sh
npm run build:lexicon
```
