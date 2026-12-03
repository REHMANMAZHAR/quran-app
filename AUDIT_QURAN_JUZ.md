# QuranToSoul — Para/Juz integrity audit (corrected)

Date: 2026-12-03
Branch: `audit/quran-text-juz-integrity`

## Corrected conclusion

The previous version of this report incorrectly treated the Madinah Mushaf Juz boundary list as universally interchangeable with South Asian Indo-Pak Para divisions. That conclusion was too broad and is withdrawn.

**Para 4 in the traditional 16-line Indo-Pak Mushaf begins at Aal-e-Imran 3:92:**

`لَن تَنَالُوا الْبِرَّ حَتَّىٰ تُنفِقُوا...`

The Madinah 15-line Mushaf's Juz 4 marker is at 3:93 (`كُلُّ الطَّعَامُ...`). This one-ayah difference is explicitly documented by sources describing both layouts:
- 16-line Indo-Pak Para 4 starts at 3:92: TajweediQuran, https://www.tajweediquran.com/16-line-quran/para/4
- A South Asian Para 4 PDF identifies the fourth Para as Aal-e-Imran 3:92–200 and An-Nisa 4:1–23: https://usf.edu.pk/Para4.pdf
- The Madinah Juz 4 index gives 3:93: https://amalkit.com/quran/juz-4

Thus QuranToSoul's current `META.juz` value of `[3,93]` is correct for the Madinah Juz convention, but does not match the Para 4 start in the Indo-Pak Mushaf the user is comparing against. Since the app offers an Indo-Pak script and uses Para terminology, this is a genuine user-facing convention mismatch that needs resolution.

## Current repository facts

- `data/meta.json`: 114 surahs, 6,236 ayahs, and 30 boundary entries.
- `data/indopak.json`: 6,236 ayah entries.
- Current Para 4 metadata: `[3,93]`.
- Current Para 4 Indo-Pak ayah text exists at `3:92` and begins with `لَن تَنَالُوا`.
- Navigation, Para go-to, progress calculations, and PDF Para export use `META.juz`; changing the boundary affects all these features.

## Do not apply a one-entry patch yet

Sources disagree on whether their displayed 30-part list is specifically the South Asian 16-line Para convention or the Madinah Juz convention. Some sources give the Madinah boundary list while using South Asian Para names. A full 30-entry Indo-Pak boundary list must be independently verified against a named, recognized 16-line Indo-Pak Mushaf (or a reliable digital transcription of its Para markers) before editing the metadata.

## Recommended implementation

Keep two explicit boundary sets rather than silently overloading one:
1. `juz_madinah` — standard Madinah 15-line Mushaf Juz starts.
2. `para_indopak` — verified South Asian 16-line Indo-Pak Para starts.

Then make the selected edition/convention control the Para picker, Para progress, go-to Para, and PDF Para range consistently. Keep Quran verse text and verse numbering unchanged; only the reading-division metadata should differ where the selected Mushaf's printed Para marker differs.

## Files inspected

- `data/meta.json`
- `data/indopak.json`
- `js/nav.js`
- `js/parts.js`
- `js/pdf.js`
- `js/reading.js`

No Quran text or production metadata has been changed.
