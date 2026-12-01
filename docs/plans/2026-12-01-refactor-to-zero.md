# Plano — refatoração completa guiada pelos quality profiles

Base: `98d9e3a` (gates por contexto + ciclos, ambos com baseline em zero).
Meta: **zero arquivos acima do teto do próprio contexto**, sem mudar comportamento, com teste para toda unidade extraída.

## Regra de execução (paralelo por ondas)

- Cada lane é um worktree próprio (`~/projects/anime-tracker-wt/<slug>`) com **posse exclusiva** dos arquivos listados. Nenhuma lane lê/edita arquivo de outra.
- Módulos novos nascem em pasta própria da lane (`<área>/<feature>/`), para duas lanes nunca criarem o mesmo arquivo.
- **Nenhuma lane roda `pnpm quality --update` nem edita `quality-baseline.json` ou `docs/`** — o `--update` é um único commit meu, depois de cada onda mergeada, para o baseline não conflitar entre lanes.
- Toda lane prova: comportamento intacto (contagem de teste não cai, nenhuma expectativa antiga editada, salvo teste novo), `pnpm -s quality` PASS, `node scripts/gate.sh` PASS 5/5, e tabela antes/depois medida.
- Depois de cada onda: revisor independente aprova antes do merge; merge por `prove-lane.sh`; `--update`; gate.

## Ondas

### Onda 1 — as três telas gigantes (3 lanes paralelas)
1. `ScoringGlobalPage.tsx` (1610 linhas, função 1077) → `pages/scoring-global/`
2. `TvSeriesPage.tsx` (1171, função 1051, cx 52) → `tv/series-screen/`
3. `SeriesPage.tsx` (1301, função 866) → `pages/series-screen/`

### Onda 2 — telas de TV e fila (4 lanes)
4. `TvShelfPage.tsx` (1239) · 5. `TvSeasonPage.tsx` (870)
6. `useTvFocus.ts` (1065) + `seriesNavigation.ts` (871) · 7. `QueuePage.tsx` (522) + `QueueRow.tsx` (461, cx 56) + `EpisodeRow.tsx` (540)

### Onda 3 — camada de API do web e componentes (2 lanes)
8. `api/scoring.ts` (763, cx 36) + `api/series.ts` (882) + `api/types.ts` (852) + `api/client.ts` (552) + `api/queueSwap.ts` (355) + `ScoringPage.tsx` (698) + `tvSeriesApi.ts` (430)
9. `components/` (SeriesCard 834, AnimeSearchPanel 684, SeriesModeModal 540, EpisodeDownloadModal cx 32, PlayerModal, AppSidebar) + `tv/episode/` (EpisodeCard 575, state cx 35, row, useRowSubfocus) + `tv/components/TvRail` + `TvPreviewPage`/`TvPlayPage` + `LibraryPage` (407) + `AnimePreviewPage` (399)

### Onda 4 — API em quatro lanes (44 arquivos)
10. `player/player.service.ts` (1313) · 11. `series/*` (service 859, episodes 560, mapper) — inclui o descompasso dos 146 arquivos do Inuyasha
12. `releases/*` + `importer/*` + `watch/*` · 13. `db/*` (queue.repository 825, types 635, rows 410, series.repository) · 14. `queue/*` + `scoring/*` + `metadata/*` + `airing/*` + `config.ts` (346)

### Onda 5 — packages (5 arquivos)
15. `title-match.ts`, `xml.ts`, `nyaa-browse.ts`, `nyaa.ts`, `parse/description-subs.ts` (318, encostado no teto)

## Dívida medida na base do plano


### web (32 arquivos)

| `apps/web/src/pages/ScoringGlobalPage.tsx` | lines 1610>350, functionLines 1077>200, complexity 38>15 | 9.5 |
| `apps/web/src/tv/TvSeriesPage.tsx` | lines 1171>350, functionLines 1051>200, complexity 52>15, complexity 17>15 | 9.2 |
| `apps/web/src/pages/SeriesPage.tsx` | lines 1301>350, functionLines 866>200, complexity 38>15 | 7.6 |
| `apps/web/src/tv/TvShelfPage.tsx` | lines 1239>350, complexity 16>15, functionLines 601>200, complexity 16>15, complexity 17>15, complexity 17>15 | 5.0 |
| `apps/web/src/tv/TvSeasonPage.tsx` | lines 870>350, functionLines 631>200, complexity 24>15, complexity 17>15 | 4.4 |
| `apps/web/src/api/scoring.ts` | lines 763>350, complexity 28>15, complexity 36>15, complexity 21>15 | 3.9 |
| `apps/web/src/tv/useTvFocus.ts` | lines 1065>350, complexity 18>15, complexity 18>15, complexity 19>15, functionLines 384>200 | 3.6 |
| `apps/web/src/pages/components/QueueRow.tsx` | lines 461>350, functionLines 290>200, complexity 56>15 | 3.5 |
| `apps/web/src/pages/components/EpisodeRow.tsx` | lines 540>350, complexity 19>15, functionLines 264>200, complexity 35>15 | 2.5 |
| `apps/web/src/pages/QueuePage.tsx` | lines 522>350, functionLines 428>200, complexity 26>15 | 2.4 |
| `apps/web/src/tv/seriesNavigation.ts` | lines 871>350, complexity 18>15, complexity 16>15, complexity 16>15, complexity 17>15, complexity 21>15 | 2.4 |
| `apps/web/src/pages/ScoringPage.tsx` | lines 698>350, functionLines 301>200, complexity 25>15 | 2.2 |
| `apps/web/src/pages/components/SeriesCard.tsx` | lines 834>350, complexity 16>15, functionLines 246>200, complexity 18>15 | 1.9 |
| `apps/web/src/api/series.ts` | lines 882>350 | 1.5 |
| `apps/web/src/tv/episode/EpisodeCard.tsx` | lines 575>350, complexity 18>15, complexity 24>15 | 1.4 |
| `apps/web/src/api/types.ts` | lines 852>350 | 1.4 |
| `apps/web/src/tv/episode/state.ts` | complexity 35>15 | 1.3 |
| `apps/web/src/pages/components/AnimeSearchPanel.tsx` | lines 684>350, functionLines 262>200 | 1.3 |
| `apps/web/src/pages/components/EpisodeDownloadModal.tsx` | complexity 32>15 | 1.1 |
| `apps/web/src/pages/AnimePreviewPage.tsx` | lines 399>350, functionLines 242>200, complexity 25>15 | 1.0 |
| `apps/web/src/tv/episode/useRowSubfocus.ts` | functionLines 212>200, complexity 29>15 | 1.0 |
| `apps/web/src/pages/LibraryPage.tsx` | lines 407>350, functionLines 317>200, complexity 18>15 | 0.9 |
| `apps/web/src/tv/episode/row.ts` | complexity 17>15, complexity 24>15 | 0.7 |
| `apps/web/src/api/client.ts` | lines 552>350 | 0.6 |
| `apps/web/src/pages/components/SeriesModeModal.tsx` | lines 540>350 | 0.5 |
| `apps/web/src/tv/components/TvRail.tsx` | lines 387>350, functionLines 268>200, complexity 16>15 | 0.5 |
| `apps/web/src/tv/tvSeriesApi.ts` | lines 430>350, complexity 16>15 | 0.3 |
| `apps/web/src/tv/TvPreviewPage.tsx` | complexity 17>15 | 0.1 |
| `apps/web/src/pages/components/PlayerModal.tsx` | complexity 16>15 | 0.1 |
| `apps/web/src/tv/TvPlayPage.tsx` | functionLines 209>200 | 0.0 |
| `apps/web/src/pages/components/AppSidebar.tsx` | lines 359>350 | 0.0 |
| `apps/web/src/api/queueSwap.ts` | lines 355>350 | 0.0 |

### api (44 arquivos)

| `apps/api/src/player/player.service.ts` | lines 1313>300, complexity 11>10, functionLines 86>80, complexity 19>10, complexity 15>10, complexity 11>10 | 5.0 |
| `apps/api/src/series/series.episodes.ts` | lines 560>300, complexity 13>10, complexity 12>10, complexity 11>10, functionLines 109>80, complexity 22>10, complexity 16>10 | 3.6 |
| `apps/api/src/releases/releases.service.ts` | lines 707>300, functionLines 149>80, complexity 23>10 | 3.5 |
| `apps/api/src/series/series.service.ts` | lines 859>300, functionLines 87>80, complexity 18>10, complexity 12>10 | 3.0 |
| `apps/api/src/config/config.ts` | lines 346>300, functionLines 163>80, complexity 24>10 | 2.6 |
| `apps/api/src/scoring/scoring.attributes.ts` | lines 439>300, complexity 12>10, complexity 15>10, complexity 18>10, functionLines 98>80, complexity 12>10 | 2.4 |
| `apps/api/src/db/repositories/queue.repository.ts` | lines 825>300, complexity 16>10 | 2.4 |
| `apps/api/src/importer/importer.service.ts` | lines 536>300, complexity 23>10, complexity 12>10 | 2.3 |
| `apps/api/src/queue/grab.service.ts` | lines 455>300, complexity 21>10 | 1.6 |
| `apps/api/src/queue/queue.service.ts` | lines 690>300, complexity 11>10, complexity 11>10, complexity 11>10 | 1.6 |
| `apps/api/src/importer/library-scan.service.ts` | lines 508>300, functionLines 95>80, complexity 17>10 | 1.6 |
| `apps/api/src/importer/map.ts` | functionLines 105>80, complexity 22>10 | 1.5 |
| `apps/api/src/watch/watch.service.ts` | lines 329>300, complexity 22>10, complexity 11>10 | 1.4 |
| `apps/api/src/metadata/client.ts` | lines 526>300, complexity 12>10, complexity 12>10 | 1.1 |
| `apps/api/src/db/types.ts` | lines 635>300 | 1.1 |
| `apps/api/src/db/repositories/series.repository.ts` | complexity 20>10 | 1.0 |
| `apps/api/src/scoring/second-level.ts` | lines 502>300, complexity 12>10, complexity 11>10 | 1.0 |
| `apps/api/src/airing/airing.service.ts` | functionLines 95>80, complexity 17>10 | 0.9 |
| `apps/api/src/metadata/search-rank.ts` | lines 405>300, complexity 15>10 | 0.8 |
| `apps/api/src/scoring/scoring.preview.ts` | lines 486>300, complexity 11>10 | 0.7 |
| `apps/api/src/releases/releases.coverage.ts` | complexity 16>10 | 0.6 |
| `apps/api/src/releases/release-descriptions.service.ts` | functionLines 102>80, complexity 13>10 | 0.6 |
| `apps/api/src/queue/dto/torrent-health.dto.ts` | complexity 15>10 | 0.5 |
| `apps/api/src/series/series.mapper.ts` | complexity 15>10 | 0.5 |
| `apps/api/src/db/rows.ts` | lines 410>300, complexity 11>10 | 0.5 |
| `apps/api/src/airing/airing.grab.ts` | complexity 11>10, functionLines 85>80, complexity 13>10 | 0.5 |
| `apps/api/src/db/ports.ts` | lines 419>300 | 0.4 |
| `apps/api/src/metadata/mapper.ts` | complexity 12>10, complexity 12>10 | 0.4 |
| `apps/api/src/series/series.translation.ts` | complexity 14>10 | 0.4 |
| `apps/api/src/downloads/download-all.service.ts` | functionLines 86>80, complexity 13>10 | 0.4 |
| `apps/api/src/db/migrations/20261030000001_init.ts` | functionLines 109>80 | 0.4 |
| `apps/api/src/importer/files.service.ts` | complexity 13>10 | 0.3 |
| `apps/api/src/queue/dto/queue-item.dto.ts` | complexity 13>10 | 0.3 |
| `apps/api/src/watch/watch.preparer.ts` | complexity 13>10 | 0.3 |
| `apps/api/src/queue/queue.stream.service.ts` | lines 373>300 | 0.2 |
| `apps/api/src/importer/library-scan.controller.ts` | complexity 12>10 | 0.2 |
| `apps/api/src/queue/torrent-watchdog.service.ts` | complexity 12>10 | 0.2 |
| `apps/api/src/series/series.airing.ts` | complexity 12>10 | 0.2 |
| `apps/api/src/metadata/season-cache.ts` | lines 332>300 | 0.1 |
| `apps/api/src/common/hub-command.client.ts` | complexity 11>10 | 0.1 |
| `apps/api/src/importer/copy.ts` | complexity 11>10 | 0.1 |
| `apps/api/src/progress/episode-list.enricher.ts` | complexity 11>10 | 0.1 |
| `apps/api/src/series/metadata.controller.ts` | complexity 11>10 | 0.1 |
| `apps/api/src/series/series.dto.ts` | lines 309>300 | 0.0 |

### packages (5 arquivos)

| `packages/indexers/src/xml.ts` | lines 442>350, complexity 20>10, complexity 21>10, complexity 11>10, complexity 18>10 | 3.3 |
| `packages/indexers/src/nyaa-browse.ts` | complexity 21>10 | 1.1 |
| `packages/indexers/src/title-match.ts` | lines 596>350, complexity 13>10 | 1.0 |
| `packages/indexers/src/values.ts` | lines 583>350 | 0.7 |
| `packages/indexers/src/nyaa.ts` | complexity 11>10 | 0.1 |

## Critério de conclusão

1. `pnpm -s quality` na `main` com **0 arquivos acima do teto** do perfil, `cycles 0 found`, duplicação sem par novo.
2. Gate 5/5 verde na `main` e CI verde.
3. Cada onda com revisão independente aprovada.
4. Nenhuma mudança de comportamento: suítes com contagem ≥ à da base (api 1363, web 968, indexers 702, domain 44, event-hub 39).
5. Tabela final antes/depois por arquivo, medida.
