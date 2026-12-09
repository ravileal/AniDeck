# Spec 35 — loading some antes do download começar

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. TDD. Sem push, merge, deploy.

## Contrato

Após clicar em `Baixar`, há um intervalo em que o card continua `missing` / "pronto para baixar", sem `data-download-busy` e sem anel, até a fila refletir o download. Medido ao vivo em 09/12: `POST /api/v1/queue` 202 às 15:14:47.687Z; às +2,8 s o card ainda estava `missing`, tag "pronto para baixar", sem busy/anel; só às +3,5 s apareceu `preparing` com `data-cancel-busy=true` e `tv-series-cancel-ring`.

Corrigir para que o feedback de loading apareça imediatamente após o clique e permaneça até o card receber o estado real da fila.

## Owner paths (escrita permitida)

- `apps/web/src/tv/series-screen/useEpisodeActions.ts`
- `apps/web/src/tv/series-screen/useSeriesScreen.ts`
- `apps/web/src/tv/episode/pending.ts` (se o tipo precisar)
- `apps/web/src/tv/episode/episode-card/media-item/double-button/**` somente se o mapeamento de pending exigir
- Testes correspondentes: `useEpisodeActions.test.ts`, `useSeriesScreen*.test.ts`, `EpisodeCard.test.tsx`, `TvSeriesPage.test.tsx`

## Ban-list

- Não editar `useEpisodeTransfers.ts`, `state.ts`, `statusTag.ts` (frente do terminal flicker).
- Não mexer em CSS, backend, hub, infra.
- Não usar timer/poll novo; não enfraquecer testes; sem skip/fake timer para esconder o gap.

## Critério de aceite (TDD)

1. **RED:** teste que simula POST 202 e fila atrasada: imediatamente após o clique o card deve ter feedback de loading; contra o código original falha com `missing`/sem busy.
2. Logo após o clique (antes da fila): tag `Iniciando download`, `data-download-busy=true` (ou anel de loading) presente; asserção negativa de "pronto para baixar" e de ausência de loading.
3. Quando a fila chega com `preparing`: o card passa a `preparing` com anel, sem piscar de volta para `missing`; o loading não é duplicado.
4. Quando a fila chega direto com amostra: o loading de início dá lugar a `baixando N%` sem regressão; 99% continua como está.
5. Se o POST falhar: loading some e a mensagem de erro aparece, sem loading eterno.
6. Suíte web completa e `node scripts/gate.sh` com `GATE: PASS`, números reais.
7. `git diff --stat`/`git status --short` com só arquivos autorizados; nenhum commit.

## Formato de saída

Curto: RED com trecho, GREEN, suíte/gate com números, diff stat.
