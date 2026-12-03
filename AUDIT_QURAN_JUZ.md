# QuranToSoul — Para/Juz and section-marker audit

Date: 2026-12-03
Branch: `audit/quran-text-juz-integrity`

## Corrected implementation

The app now maintains two separate division lists:

- `META.juz`: the existing Madinah 15-line Uthmani Juz boundaries. These are retained unchanged.
- `META.para`: the 30 opening references for the traditional 16-line Indo-Pak Taj Company layout.

The selected Quran script controls which division list drives Para/Juz navigation and calculations. Indo-Pak script uses `META.para`; Uthmani/Madinah script uses `META.juz`.

The 16-line reference used for the new list is TajweediQuran's digitised Taj Company arrangement. Its source notes identify the 16-line layout as QUL Indo-Pak Nastaleeq text in the traditional 16-line Taj Company page layout (548 pages), and distinguish it from its separate 15-line Madani layout. Each Para page gives its opening surah and ayah: https://www.tajweediquran.com/about and https://www.tajweediquran.com/16-line-quran/para/

## 16-line Indo-Pak Para starts now stored in `META.para`

| Para | Start | Opening words / name |
|---:|---:|---|
| 1 | 1:1 | Alif Lam Meem |
| 2 | 2:142 | Sayaqool |
| 3 | 2:253 | Tilkar Rusul |
| 4 | 3:92 | Lan Tanalu |
| 5 | 4:24 | Wal Muhsanat |
| 6 | 4:148 | La Yuhibbullah |
| 7 | 5:83 | Wa Iza Samiu |
| 8 | 6:111 | Wa Lau Annana |
| 9 | 7:88 | Qalal Malao |
| 10 | 8:41 | Walamu |
| 11 | 9:94 | Yatazeroon |
| 12 | 11:6 | Wa Ma Min Dabbah |
| 13 | 12:53 | Wa Ma Ubarriu |
| 14 | 15:2 | Rubama |
| 15 | 17:1 | Subhanallazi |
| 16 | 18:75 | Qala Alam |
| 17 | 21:1 | Iqtaraba |
| 18 | 23:1 | Qad Aflaha |
| 19 | 25:21 | Wa Qalallazina |
| 20 | 27:60 | Amman Khalaq |
| 21 | 29:45 | Utlu Ma Uhiya |
| 22 | 33:31 | Wa Man Yaqnut |
| 23 | 36:22 | Wa Mali |
| 24 | 39:32 | Faman Azlam |
| 25 | 41:47 | Ilaihi Yuraddu |
| 26 | 46:1 | Ha Meem |
| 27 | 51:31 | Qala Fama Khatbukum |
| 28 | 58:1 | Qad Sami Allah |
| 29 | 67:1 | Tabarakallazi |
| 30 | 78:1 | Amma |

Notable differences from the Madinah list include Para 4 (3:92 vs 3:93), Para 7 (5:83 vs 5:82), Para 11 (9:94 vs 9:93), Para 14 (15:2 vs 15:1), Para 20 (27:60 vs 27:56), Para 21 (29:45 vs 29:46), and Para 23 (36:22 vs 36:28).

## App paths updated

- `data/meta.json`: added `para`; existing `juz` list retained.
- `js/core.js`: added selected-division helpers; Para/Juz drawer and first-ayah class use the selected list.
- `js/nav.js`: Para picker, current Para calculation, and selection use the selected list.
- `js/reading.js`: Go to Para uses the selected list.
- `js/pdf.js`: Para PDF selection and verse ranges use the selected list.
- `js/v57.js`: reading progress range and quarter ticks use the selected list; switching script refreshes the progress calculation.
- `js/v43.js`: Ruku detail's Para number follows the selected list.
- `js/study.js`: Para heading bands and quarter-marker suppression follow the selected list.
- `css/app.css`: opening ayah of the active Para/Juz is rendered with inverted foreground/background colours.

## Ruba, Nisf and Salasa marker audit

`data/marks.json` contains 90 quarter markers. Re-grouping them against the new 16-line Para starts produces exactly three markers in every Para, in the expected order:

1. Ruba (1/4)
2. Nisf (1/2)
3. Salasa (3/4)

There are no missing or extra quarter entries in that structural check. The existing marker coordinates have been preserved; the reader continues to place each label at the end of the ayah immediately before the quarter begins, including across surah boundaries. The markers are now suppressed only when their opening ayah is also a start of the selected Para/Juz convention.

This is a structural audit of the stored marker set and its placement logic. It is not a claim that all 90 individual positions have been independently compared against a page-image scan of a printed Mushaf; that would require a separately sourced page-by-page marker transcription.

## Safety / scope

- No Quran Arabic text or ayah numbering was changed.
- No existing Madinah Juz boundaries were changed.
- The default/main branch has not been changed; all work remains on this audit branch.
- The app's text-script selection is the switch between the Indo-Pak Para convention and the Madinah Juz convention.
