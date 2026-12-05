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

A1/A3/A4 falham no código original (não há badge, o texto antigo não existe e o `aria-label` não
carrega tag). A2 é o guarda contra dois badges. A5 é **pino de comportamento existente**, não código
novo desta lane: a invalidação e a releitura do delete já vinham da base
(`useSeriesRemoval.ts:196/199` + `useEpisodeData.invalidate` + `episodePlayback`). O teste planta o
dado stale (25 % assistido e resposta `playable`) e prova que ele não sobrevive ao DELETE; o que era
vermelho antes desta lane era só o badge, que não existia.

## Resultado

Mapa final (ajustado ao estado real do front): `removing` → `removendo`; `pending.action='cancel'`
(queuing/waiting) → `cancelando`; `failed` → `falhou`; `downloading` com `transfer.kind='moving'` →
`baixando N%` (sem percentual → `baixando`); todo outro estado em voo (`preparing`, `queued`,
`undetermined`, `stalled`, `absent`, `arrived`/importing) → `processando`; `upcoming` com
`monitored` → `aguardando lançamento`, sem monitoramento → `pronto para agendar`; `downloaded` e
`unanswered` → `baixado`; `missing` e `unavailable` → `pronto para baixar`. O sample do front
(`TransferVerdict`) carrega só `kind` e `percent`, sem peers/velocidade, então o badge não inventa
esses número; o percentual do cliente é o único número pintado.

| # | Veredito | Prova |
| --- | --- | --- |
| A1 | PASS | Matriz de 11 estados em `display.test.ts:347`, cada caso afirma a tag esperada e a ausência das outras 8 (`spoken(...) === [expected]`); DOM em `EpisodeCard.test.tsx:898`. |
| A2 | PASS | `display.test.ts` — `cancelando` vence `downloading 42%`; `removendo` vence `failed` + `cancelando`; `statusTagOf` aplica a ordem em `statusTag.ts:68`. |
| A3 | PASS | `EpisodeCard.test.tsx:912`: exatamente um `.tv-series-status-tag`; `.tv-series-item-state`, `.tv-series-seal`, `.tv-series-item-detail`, `[data-tv-removal-band]` e `.tv-series-spinner` ficam nulos; `textContent` mantém só código, título e badge. |
| A4 | PASS | `display.ts:152` compõe `label` com `withStatusTag`; `display.test.ts:347` confere `label` por estado; `EpisodeCard.test.tsx:945` lê o `aria-label` do card. Correção do reviewer: no undo aberto o `aria-label` fala `removido` **uma vez** (nunca `removido, removendo`), com teste em `display.test.ts` (`the removal speaks its own word once`). |
| A5 | PASS | **Pino de comportamento da base** (a invalidação mora em `useSeriesRemoval.ts:196/199`, não no diff desta lane). `TvSeriesPage.test.tsx:4946` mede antes/durante/depois: `data-playable="true"`, barra `25%`, `6 de 24 min assistidos`, badge `baixado` → `removing`, sem barra/playable, badge `removendo` → `missing`, badge `pronto para baixar`, sem `assistid`/`faltam` e `data-playable="false"`. |
| A6 | PASS | `TvSeriesPage.test.tsx:4992`: após a janela, badge `pronto para baixar`; o novo download pinta `processando`; o primeiro sample do torrent novo (`percent:0`, `status:4`, `rateDownload>0`) pinta `baixando 0%`, sem o `25%` antigo (linha 5112). |
| A7 | PASS | `TvSeriesPage.test.tsx:5120`: `.tv-series-status-tag` usa `background`/`color`/`border-color` em `var(--…)`, fonte de 14 px e `transition: none` no bloco `prefers-reduced-motion` (`tvSeries.css:1015`); os fallbacks do badge seguem a paleta de `theme.css` (`#0b1422`, `#eaf0f8`, `#9fb4cd`, `#00c9a7`, `#f87171`). `pnpm visual` → `108 passed`, `3 skipped` com o baseline `/tv/series/2@*` intacto. |
| A8 | PASS | `node scripts/gate.sh` → `GATE: PASS` (8/10: lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test; player/visual pulados por ambiente). `nx test web`: `137 files`, `1732 passed`; `pnpm tv-anim`: `10 passed`. |

Pendência de integração (não re-gravada, como o plano manda): `VISUAL_PORT=5345 pnpm tv-nav --grep
tv-series` → `7 passed, 1 failed`, e a única diferença é o texto do `aria-label` que agora termina na
tag (`…, pronto para assistir` → `…, pronto para assistir, baixado`) em `tests/tv-nav/<…>.json`.
Nenhuma seta mudou de vizinho; o grafo precisa ser re-gravado na integração (`TV_NAV_UPDATE=1`).
