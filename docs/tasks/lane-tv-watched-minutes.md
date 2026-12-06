Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# Lane — TV watched minutes vs download progress

Branch: `lane/tv-watched-minutes` (worktree `~/projects/.worktrees/anime-tracker-tv-watched-minutes`).
Base: `main` (9815c54).

## Problema

Ao dar play num EP que ainda está baixando, o botão de play deve mostrar os minutos assistidos
relativos ao **total** do episódio, não ao % baixado. Se o anime ainda tiver baixando depois de
assistirmos algo, o botão de play fica com os minutos assistidos, mas o botão de download deve
continuar seu carregamento.

## Contrato

1. **Backend (verificação):** `isWatched`/progresso usam posição/duração total (`progress.dto.ts`);
   um relatório com position < 10 s não grava (piso já existe). Se houver um bug (ex.: watched
   calculado sobre bytes baixados), corrigir e documentar. Senão, apenas testar e registrar.
2. **Frontend (play button):** quando o EP está baixando e tem progresso assistido
   (`episode.progress` não nulo), o círculo central mostra os minutos assistidos (face) e o anel de
   progresso assistido (`ringPercent = watched %`), **não** o anel de download. Quando não há
   progresso assistido, mantém o comportamento atual (anel de download + “Assistir enquanto baixa ·
   N%”).
3. **Frontend (download button):** o corner de download/cancelar continua mostrando o progresso de
   download (indeterminado ou aro no %), independente do progresso assistido. O `aria-label` do corner
   de cancelar inclui o percentual durante o download.
4. **Rotulação:** o `aria-label` do círculo central, quando há progresso assistido, fala os minutos
   assistidos, não “Assistir enquanto baixa · N%”.
5. Não implementar a tag de status (lane `tv-status-tags` já fez) nem mexer nos botões de ação
   (lane `tv-card-actions` já fez). Conflitos em `orb.tsx`, `info.tsx`, `display.ts` são esperados.

## Owner paths

- `apps/web/src/tv/episode/episode-card/still/orb.tsx`
- `apps/web/src/tv/episode/episode-card/still/info.tsx` (só `OrbSurface`/`orbLabel`/`orbKind`)
- `apps/web/src/tv/episode/display.ts` (`downloadingOrb`, `ringPercent`, `label`)
- `apps/web/src/tv/episode/row.ts` (leitura; `downloadPercent`, `progressPercent`)
- `apps/web/src/tv/episode/episode-card/still/buttons.tsx` (só `aria-label` do corner de cancelar)
- `apps/api/src/progress/progress.dto.ts`, `episode-progress.service.ts` (verificação/teste)
- `apps/web/src/player/progressReport.ts` (verificação)
- testes: `orb`/`display`/`EpisodeCard`/`TvSeriesPage`/`progress`
- `docs/tasks/lane-tv-watched-minutes.md`, `TODO.md`

## Ban-list

- Não implementar badge de status.
- Não alterar os botões de ação (retry/info/monitor) nem a tabela `EPISODE_CARD_ACTIONS`.
- Não mudar a rota/payload de progresso.
- Não tocar em `tv.css` nem em `playerLoad*`.

## Critérios de aceite

| # | Critério | Prova |
| --- | --- | --- |
| A1 | EP baixando com progresso assistido: círculo central mostra minutos, anel de progresso assistido, não de download | componente + `display.test` |
| A2 | EP baixando sem progresso assistido: mantém “Assistir enquanto baixa · N%” e anel de download | componente + `display.test` |
| A3 | Corner de download/cancelar mostra progresso de download em ambos os casos | componente |
| A4 | `aria-label` do círculo central não diz o % de download quando há progresso assistido | teste de a11y |
| A5 | Backend: watched usa posição/duração total, 10 s floor, quick play não marca | teste de API |
| A6 | `node scripts/gate.sh` → `GATE: PASS` | saída no Resultado |

## Resultado

| # | Veredito | Prova |
| --- | --- | --- |
| A1 | | |
| A2 | | |
| A3 | | |
| A4 | | |
| A5 | | |
| A6 | | |
