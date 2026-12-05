Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# Lane — TV status tags and fresh data

Branch: `lane/tv-status-tags` (worktree `~/projects/.worktrees/anime-tracker-tv-status-tags`).
Base: `feat/episode-refresh`.

## Problema

As legendas do card da TV foram removidas por inteiro; o dono quer **uma tag de status visível** de
volta, inclusive para estados em curso. E, ao deletar um EP, o card não pode mostrar dado stale de
progresso/leitura.

## Contrato

1. Um badge compacto por card, com o vocabulário do dono e esta prioridade quando mais de um estado
   se aplica: `removendo` > `cancelando` > `falhou` > `baixando`/`processando` >
   `aguardando lançamento`/`pronto para agendar` > `baixado` > `pronto para baixar`.
2. Mapa base (ajustar ao estado real, documentando no Resultado):
   - removing → `removendo`
   - cancelamento em voo → `cancelando`
   - failed → `falhou`
   - downloading com percentual → `baixando N%`
   - preparing/queued/processando com amostra → `processando` (com peers/velocidade quando houver)
   - upcoming monitorado → `aguardando lançamento`
   - upcoming não monitorado → `pronto para agendar`
   - downloaded → `baixado`
   - missing/unavailable → `pronto para baixar`
3. O badge é o **único** texto de estado visível; código e título ficam; o resto continua sem legenda.
   O `aria-label` do card inclui o texto do badge.
4. Item 3 no front: após deletar um EP, invalidar/atualizar a leitura para o card não exibir progresso,
   playback ou “assistido” antigos; o card cai em `pronto para baixar` e um novo download começa em 0.
5. Não tocar nos botões/ações (lane tv-card-actions) nem no backend (lane api-episode-lifecycle).

## Owner paths

- `apps/web/src/tv/episode/display.ts`, `stillNote.ts`, `copy.ts`, `state.ts` (leitura)
- novo `apps/web/src/tv/episode/episode-card/still/StatusTag.tsx` (ou nome equivalente)
- `apps/web/src/tv/tvSeries.css` (só o badge)
- `apps/web/src/tv/episode/EpisodeListItem.tsx` / `StillCard.tsx` (só o slot do badge; conflito
  esperado com a lane de botões)
- hooks de dados/`useEpisodeData`, `useSeriesScreen`, `useSeriesRefresh` e o fluxo de delete do front
- testes de componente/transição/estado
- `docs/tasks/lane-tv-status-tags.md`, `TODO.md`

## Ban-list

- Não tocar em `buttons.tsx`, `orb.tsx`, `info.tsx`, ações/verbs.
- Não alterar API, player, deploy.
- Não reintroduzir as legendas antigas (selo/frase/detalhe); só o badge.

## Critérios de aceite

| # | Critério | Prova |
| --- | --- | --- |
| A1 | Cada estado pinta a tag correta e só ela | matriz de estados com positivo/negativo |
| A2 | Prioridade entre estados concorrentes | teste com cancelando + baixando, removendo + falhou |
| A3 | Card sem as legendas antigas; badge é o único texto de estado | varredura de `textContent` |
| A4 | `aria-label` carrega a tag | teste de acessibilidade |
| A5 | Delete limpa o dado stale do card | transição antes/durante/depois |
| A6 | Redownload após delete começa em 0 | teste de jornada |
| A7 | `prefers-reduced-motion` e tokens do badge | contrato CSS |
| A8 | `node scripts/gate.sh` → `GATE: PASS` | saída no Resultado |

## Regressão pinada

A1/A3 falham no código atual (não há badge e o texto antigo não existe), A5 falha com o dado stale
plantado. A prioridade A2 é o guarda contra dois badges.

## Resultado

| # | Veredito | Prova |
| --- | --- | --- |
| A1 | | |
| A2 | | |
| A3 | | |
| A4 | | |
| A5 | | |
| A6 | | |
| A7 | | |
| A8 | | |
