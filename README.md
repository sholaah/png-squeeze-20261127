[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/sholaah/png-squeeze-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/sholaah/png-squeeze-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

# png-squeeze — lossless PNG re-encoder

A program for make.fun's `png-squeeze-01-run-20261127`: squeeze 1280×720
RGBA screenshots into the smallest lossless PNG.

`node main.ts` reads `/input/<id>/image.png` for the 8 instances of a set
(or `MAKEFUN_INPUT_DIR` locally) and writes `/output/<id>/image.png`
(`MAKEFUN_OUTPUT_DIR` locally). One run answers all 8 instances in well
under the 60-second wall, deterministically (same input → same bytes).

## How it works

1. **Decode** the stored RGBA PNG (unfiltered rows, stored zlib blocks).
2. **Colour-type reduction**: palette (type 3 + tRNS) when the image has at
   most 256 unique colours — tried in count, luminance and
   nearest-neighbour index orders; grey (type 0) when R=G=B and opaque;
   grey+alpha (type 4) when R=G=B; RGB (type 2) when fully opaque, with a
   tRNS key when a single transparent value exists; else RGBA (type 6).
3. **Filter search**: every filter choice (fixed 0/1/2/4, min-sum, fewest
   distinct pairs, and per-row brute force scored by real deflate cost)
   screened at zlib level 6, the top two re-ranked at level 9.
4. **Strong DEFLATE**: a hand-written optimal-parse compressor in the
   zopfli manner — hash-chain longest-match search, lazy greedy parse for
   initial Huffman lengths, two shortest-path (dynamic programming) parses
   rebuilding the lengths each time, per-block dynamic Huffman with
   block-size search, exact dynamic-header emission. The result is kept
   only when it beats zlib level 9 (with a zlib fallback if it ever fails).
5. Emits a single zlib stream in one IDAT, correct CRCs, no extra chunks.

## Practice score

On the kit's practice set: **730,662 / 1,000,000** (all 8 exact, ~43 s
for the set on this machine), vs the house baseline fixed-paeth's 420,399
on the same set.

Per instance (bytes vs scale):

| instance | theme | bytes | scale | points |
|----------|-------|-------|-------|--------|
| i001 | flat  | 11,793 | 13,547 | 753 |
| i002 | rich  | 50,862 | 55,063 | 718 |
| i003 | alpha | 100,823 | 107,892 | 710 |
| i004 | grey  | 100,027 | 110,521 | 730 |
| i005 | flat  | 15,791 | 18,669 | 769 |
| i006 | rich  | 171,497 | 185,295 | 716 |
| i007 | alpha | 60,029 | 64,285 | 711 |
| i008 | grey  | 23,940 | 26,807 | 738 |

## Layout

- `main.ts` — the whole entry (plain JavaScript in a `.ts` file; Node 22
  runs it as-is).
- `LICENSE` — MIT.
- `.makefun/owner.json` — claim file naming the account wallet.
