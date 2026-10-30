# Real release-title corpus (parser/scorer fixtures)

Captured **2026-10-30** from this box with the live probe:

```sh
bash scripts/probe-indexers.sh --sample "PT-BR"
bash scripts/probe-indexers.sh --sample "ToonsHub"
bash scripts/probe-indexers.sh --sample "Erai-raws"
bash scripts/probe-indexers.sh --sample "One Piece"
bash scripts/probe-indexers.sh --sample "Sousou no Frieren"
bash scripts/probe-indexers.sh --sample "HorribleSubs Yagate"
```

`--sample` prints exactly 20 unique titles per query on stdout (diagnostics go to stderr), so the
list is reproducible without touching the parser. The 25 lines in `titles.txt` are the subset of
those captures kept as-is — no title was rewritten, shortened or normalised. They cover the shapes
the parser must survive:

| Shape | Examples in the corpus |
|---|---|
| PT-BR verdict | `[WF]`, `[FênixFansub]`, `[BD_SUBS]` releases |
| Multi-subs verdict | `[Erai-raws]`, `[ToonsHub] ... (Multi-Subs)`, `MULTi` scene names |
| English-only verdict | `... CR WEB-DL ...` (CR alone is not a PT-BR signal, F2) |
| Unknown verdict | `[ToonsHub]` / `[Sick-Fansubs]` / `[HorribleSubs]` without a subs token |
| Resolution | 480p, 720p, 1080p, 2160p, `1920x1080`, missing |
| Source/codec | BD, WEB-DL, WEBRip, x264, H.264, AVC, x265, HEVC |
| Episodes | `- 04`, `S02E15`, `S01E01-02`, `EP1180`, `1179v1` |
| Season packs | `2nd Season` (no episode), `S02` scene name |

`expected.json` maps each title to `{resolution, episodes, subs, verdict}`. It was reviewed line by
line against the real title, then used by
`packages/indexers/test/release-fixtures.spec.ts`; no expectations are duplicated in test code.

To refresh after a feed drifts:

```sh
bash scripts/probe-indexers.sh --sample > fixtures/releases/titles.txt
```

Then re-review `expected.json` (the unit tests pin the rules; this file pins real-world behaviour).
