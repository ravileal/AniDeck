Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 55 — TV como front padrão; desktop removido

## Objetivo

O modo TV (`/tv`, `/tv/*`) passa a ser o **único front** do app. O desktop (sidebar, páginas `/`, `/series/:id`, `/queue`, `/scoring`, `/season`, `/anilist/:anilistId`, `/series/:id/scoring`) é **removido do repo**. As rotas TV viram rotas raiz sem prefixo `/tv`.

## Escopo (owner paths — só estes)

| Arquivo | Ação |
|---------|------|
| `apps/web/src/routes.tsx` | Reescreve: `/` → `TvShellPage`; `/tv` → redirect 302 `/`; `/tv/season` → `/season`; `/tv/series/:id` → `/series/:id`; `/tv/anilist/:anilistId` → `/anilist/:anilistId`; `/tv/play` → `/play`; remove rotas desktop |
| `apps/web/src/App.tsx` | Remove `detectTvMode` do `Shell`; `tvMode` vira `true` constante; remove `AppSidebar` import/uso; `tv-mode` class sempre presente |
| `apps/web/src/tv/TvShellPage.tsx` | Remove `TvSplash` import se splash não for mais usado (ver abaixo); `pickSection` vira no-op ou `/` |
| `apps/web/src/tv/TvSplash.tsx` | **Mantém** (splash abre o app) |
| `apps/web/src/pages/*.tsx` (desktop) | **APAGA**: `LibraryPage.tsx`, `SeriesPage.tsx`, `ScoringPage.tsx`, `ScoringGlobalPage.tsx`, `AnimePreviewPage.tsx`, `SeasonPage.tsx`, `QueuePage.tsx`, `components/ContinueWatching.tsx`, `components/SeriesCard.tsx`, `components/AnimeSearchPanel.tsx`, `components/library/*`, `components/series-screen/*` (exceto o que TV reusa), `pages/scoring/*`, `pages/components/anime-preview/*`, `pages/queue-screen/*` (exceto o que TV reusa) |
| `apps/web/src/components/AppSidebar.tsx` | **APAGA** |
| `apps/web/src/components/AppHeader.tsx` (se existir) | **APAGA** |
| `apps/web/src/tv/TvSeriesPage.tsx` | Move rota para `/series/:id` (sem mudança de código) |
| `apps/web/src/tv/TvPreviewPage.tsx` | Move rota para `/anilist/:anilistId` |
| `apps/web/src/tv/TvSeasonPage.tsx` | Move rota para `/season` |
| `apps/web/src/tv/TvPlayPage.tsx` | Move rota para `/play` |
| `apps/web/src/tv/TvShelfPage.tsx` | Move rota para `/` (já é o child default do `TvShellPage`) |
| `webos/index.html` | `route: '/'` (era `/tv`) |
| `apps/web/src/tv/tvMode.ts` | **Mantém** `detectTvMode` (fallback `?tv=1`/UA webOS para testes/previews) |
| `apps/web/src/tv/tvRelaunch.ts` | Mantém (gate UA+pointer grosso) |
| `apps/web/src/api/series.ts` + barrels | Mantém (TV reusa `fetchSeries`, `fetchAnimePreview`, `addAnimeToLibrary`, `fetchSeasonalAnime`, etc.) |
| `apps/web/src/api/scoring.ts` | **APAGA** (scoring era só desktop) |
| `apps/web/src/api/queue.ts` | Mantém (TV usa queue via shelf actions; SSE `useQueueStream` pode ser removido se TV não usa) |
| `tests` | Atualiza/limpa testes das páginas removidas; mantém testes TV |

## Ban-list (não tocar)

- `apps/web/src/tv/TvSplash.tsx`, `TvSplashLoader.tsx`, `useSplashWait.ts` — splash continua abrindo o app
- `apps/web/src/tv/TvDetailShell.tsx` — wrapper da série/preview TV
- `apps/web/src/tv/episode/*` — ações/estado de episódio TV
- `apps/web/src/tv/series-screen/*` — view TV da série
- `apps/web/src/tv/season-screen/*` — view TV da temporada
- `apps/web/src/state/useApi.ts` — hook de config continua
- `apps/web/public/brand/splash-lockup.svg` — asset da splash
- Player (`@ravileal/liveplay-player`) — contrato intacto

## Mudança de APIs (o que some)

| Endpoint | Era usado por | Decisão |
|----------|---------------|---------|
| `GET /api/v1/scoring/*` | `ScoringPage`, `ScoringGlobalPage` | **Remove** — scoring era só desktop |
| `GET /api/v1/queue` (SSE) | `QueuePage` (`useQueueStream`) | **Remove** se TV não usa; TV usa `queue` via shelf actions (botões) — SSE só para live numbers no desktop |
| `POST /api/v1/queue/:id/resume|pause|cancel|delete-files` | `QueuePage` + TV shelf | **Mantém** — TV usa via botões na shelf |
| `GET /api/v1/series` (library) | `LibraryPage`, `SeasonPage`, `AnimePreviewPage`, TV shelf | **Mantém** |
| `GET /api/v1/series/:id` + episodes | `SeriesPage`, `TvSeriesPage` | **Mantém** |
| `GET /api/v1/metadata/season` | `SeasonPage`, `TvSeasonPage` | **Mantém** |
| `GET /api/v1/metadata/search` | `AnimePreviewPage`, `AnimeSearchPanel` (desktop), TV search | **Mantém** |
| `POST /api/v1/series` (add) | `SeasonPage`, `AnimePreviewPage`, TV shelf search | **Mantém** |

## Contrato de rotas (novo)

| Rota antiga (TV) | Nova rota (raiz) | Componente |
|------------------|------------------|------------|
| `/tv` | `/` | `TvShellPage` (child: `TvShelfPage`) |
| `/tv/season` | `/season` | `TvShellPage` + `TvSeasonPage` |
| `/tv/series/:id` | `/series/:id` | `TvDetailShell` + `TvSeriesPage` |
| `/tv/anilist/:anilistId` | `/anilist/:anilistId` | `TvDetailShell` + `TvPreviewPage` |
| `/tv/play` | `/play` | `TvPlayPage` |
| `/tv` (alias) | `/` | **Redirect 302** pra `/` |
| `/` (desktop) | **Removida** | — |
| `/queue` | **Removida** | — |
| `/scoring` | **Removida** | — |
| `/series/:id` (desktop) | **Removida** | — |
| `/series/:id/scoring` | **Removida** | — |
| `/season` (desktop) | **Removida** | — |
| `/anilist/:anilistId` (desktop) | **Removida** | — |

## Critério de aceite (antes/durante/depois, asserção dupla)

- **R1 redirect raiz:** `GET /` serve o TV shell (splash + shelf) — antes: 404 ou desktop; depois: shell TV renderizado.
- **R2 rotas TV mapeadas:** `/series/8`, `/season`, `/anilist/123`, `/play` funcionam e renderizam as telas TV — antes: 404; depois: 200 + HTML TV.
- **R3 rotas desktop somem:** `/queue`, `/scoring`, `/series/8` (desktop), `/series/8/scoring`, `/season` (desktop), `/anilist/123` (desktop) → 404 (NotFoundPage) — antes: 200 desktop; depois: 404.
- **R4 webOS shell:** `webos/index.html` aponta `route: '/'` e abre o app na shelf — antes: `/tv`; depois: `/`.
- **R5 splash intacto:** primeira visita a `/` mostra splash → shelf — comportamento idêntico ao `/tv` anterior.
- **R6 detectTvMode mantido:** `?tv=1` e UA webOS ainda retornam `true` (teste unitário passa).
- **R7 arquivos desktop apagados:** `git status` mostra apenas deleções dos paths listados + rotas novas; nenhum arquivo desktop sobra em `apps/web/src/pages/`, `apps/web/src/components/` (exceto TV), `apps/web/src/api/scoring.ts`.
- **R8 testes:** suíte web (`nx test web`) verde; testes de rotas desktop removidos ou adaptados; testes TV passam.

## Prova exigida no retorno

- `git diff --stat` mostrando deleções desktop + rotas novas.
- `curl -I http://192.168.1.12:8482/` → 200 + shell TV (splash/shelf).
- `curl -I http://192.168.1.12:8482/series/8` → 200 + TV series page.
- `curl -I http://192.168.1.12:8482/queue` → 404.
- `curl -I http://192.168.1.12:8482/scoring` → 404.
- `grep -r "detectTvMode" apps/web/src/tv/tvMode.ts` → função mantida.
- `cat webos/index.html | grep route` → `route: '/'`.
- Suíte web `nx test web` contagem pass/fail.
- **NÃO commita, NÃO push, NÃO deploy** — operador aprova primeiro.
