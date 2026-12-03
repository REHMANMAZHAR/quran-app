# QuranToSoul — Para/Juz integrity audit

Date: 2026-12-03
Branch: `audit/quran-text-juz-integrity`
Scope: Juz/Para boundaries, labels, Indo-Pak mapping, navigation and PDF range logic.

## Result

**No incorrect Juz/Para start coordinate was found. No Quran text or metadata was changed.**

- `data/meta.json` contains 114 surahs and 6,236 ayahs in total.
- It contains exactly 30 Juz start coordinates.
- All 30 coordinates match the standard Hafs list published in independent Juz indexes; the full list is also published as Tanzil-derived metadata by NMCC.
- `data/indopak.json` contains 6,236 ayah entries. All 30 Juz-start references have corresponding Indo-Pak text entries.
- The first words at the starts align with the familiar Para labels in the app. A label is not always the literal first word of the boundary ayah: for example, Para 4 is traditionally called “Lan Tanalu”, while its boundary is Aal-e-Imran 3:93, whose first words are “كُلُّ الطَّعَامِ”. This is a naming convention, not evidence that the boundary should be moved to 3:92.
- Navigation uses the same `META.juz` coordinates for Para selection and Para lookup.
- PDF export constructs each Para from its start coordinate up to (but not including) the next Para start; the array slicing is consistent with inclusive Quran ayah numbering.

## Verified start coordinates (Hafs numbering)

1. 1:1
2. 2:142
3. 2:253
4. 3:93
5. 4:24
6. 4:148
7. 5:82
8. 6:111
9. 7:88
10. 8:41
11. 9:93
12. 11:6
13. 12:53
14. 15:1
15. 17:1
16. 18:75
17. 21:1
18. 23:1
19. 25:21
20. 27:56
21. 29:46
22. 33:31
23. 36:28
24. 39:32
25. 41:47
26. 46:1
27. 51:31
28. 58:1
29. 67:1
30. 78:1

## Important numbering note

Some technical references show different verse numbers for certain Juz starts in Warsh compared with Hafs. Those are Qira'at/ayah-numbering differences, not a general Indo-Pak-script versus Madinah-script difference. QuranToSoul's Uthmani font is explicitly the King Fahd Hafs font, and the app's text source is described as Uthmani/Hafs. For the usual Pakistani Hafs Mushaf, the coordinates above are the appropriate comparison.

## Code paths checked

- `data/meta.json`: surah counts, total ayahs, 30 Juz starts.
- `data/indopak.json`: coverage of all 6,236 ayahs and all Juz starts.
- `js/nav.js`: Para picker, `paraOf`, Para selection.
- `js/parts.js`: Indo-Pak per-word text selection and fallback behaviour.
- `js/pdf.js`: Para-to-surah/ayah range construction and PDF text rendering.
- `js/reading.js`: Para go-to and reading-script controls.
- `about.html`: stated text sources and attribution.

## Recommendation

Do not alter the 30 starts. If a printed Mushaf appears to show a different number, first identify its Riwayah/ayah-numbering convention and compare the actual opening Arabic words, not page numbers or Para-name labels. If the user can share a photo of the printed Para marker and the app screen, the exact discrepancy can be resolved without guessing.
