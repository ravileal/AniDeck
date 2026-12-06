Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# TV cancel polish + tag position

## Contexto
Branch `main` em `/home/ravi/projects/anime-tracker`. Bugs reportados pelo usuário após deploy de `de3597a`:
1. Ao iniciar cancelamento o loading parece verde e ainda dá para dar play no EP; status fica como "processando". Cancelamento não acontece de fato (usuário pergunta se falta algo no Hub).
2. A TAG do EP deve ficar abaixo do nome do EP (embaixo de "Episódio 9").

## Root cause (evidência)
- O botão de cancelar tem 2 passos: 1º clique arma confirmação (`subfocus.pressCancel` seta `question`), 2º clique executa `cancelRow`. Durante a confirmação NÃO há `pending` de cancel — só `confirming=true`.
- `statusTagOf` só mostra `cancelando` quando `pending.action==='cancel'` e phase!=error (`apps/web/src/tv/episode/statusTag.ts`). Logo na confirmação o tag continua `baixando/processando` (vem do estado downloading). Isso confunde.
- O anel do botão cancelar durante confirmação mostra o progresso do download (accent/verde) porque `cancelRingOf` retorna progresso quando não busy (`apps/web/src/tv/episode/episode-card/still/info.tsx`). Isso parece "loading verde de cancelamento".
- O card bloqueia onClick quando `cancelOwnsCard` (confirming||busy) e `activateRow` bloqueia via `cancelOwns` (`useEpisodeActions.ts`), mas o CSS só bloqueia pointer-events em `[data-card-cancel-busy='true']` (`apps/web/src/tv/tvSeries.css`), não em confirming. Também falta bloqueio de pointer-events na confirmação => cliques podem vazar por caminhos não-React.
- O backend de cancel (`apps/api/src/queue/queue.lifecycle.ts cancel()`) já faz: transition para cancelled, remove torrent via transmission, remove arquivos. Não publica evento Hub — e não precisa; o fluxo de download é transmission. O "não cancela" relatado provavelmente é o usuário preso na etapa de confirmação sem perceber (UI ambígua) OU o cancel não sendo disparado. Precisamos garantir que o 2º passo dispare e que o feedback seja inequívoco.
- Tag: `StillCard.tsx` renderiza `<StatusTag>` como irmão entre thumb e body; usuário quer abaixo do nome do episódio.

## O que fazer (mínimo, sem refatorar fora do escopo)

### A) Cancelamento inequívoco (front)
1. `apps/web/src/tv/episode/statusTag.ts`: mostrar `cancelando` também quando `confirming` (novo arg/opção) — prioridade: removendo > (cancelando se pending cancel OU confirming) > falhou > inFlight > settled. Atualizar assinatura/uso em `display.ts` (que já recebe `context.confirming`).
2. `apps/web/src/tv/episode/episode-card/still/info.tsx` `cancelRingOf`: quando `confirming` (passar flag) e não busy, retornar indeterminate? NÃO — confirmação não é loading. Melhor: manter progresso mas o botão deve ganhar tom de perigo. Tratar via CSS/data attribute.
3. `apps/web/src/tv/episode/episode-card/still/buttons.tsx` CancelCorner: `data-cancel-confirm` já existe; garantir que quando confirming o visual seja danger (vermelho) e não pareça "loading verde". Não inventar spinner na confirmação.
4. `apps/web/src/tv/episode/episode-card/still/StillCard.tsx`: durante confirming, também bloquear pointer-events no card via data attribute (não só busy). `data-card-cancel-confirming` já existe; CSS deve cobrir. Também manter `aria-disabled` e `onClick` undefined (já tem).
5. `apps/web/src/tv/tvSeries.css`: 
   - bloquear pointer-events quando `[data-card-cancel-confirming='true']` também (além de busy).
   - tornar o estado confirmando do botão cancel visualmente perigo/vermelho (borda/glyph/ring de perigo) — não verde. O anel de progresso durante confirmação deve usar cor de perigo, não accent.
   - manter loading busy vermelho como já está.
6. `apps/web/src/tv/series-screen/useEpisodeActions.ts` `cancelRow`: manter como está (já bloqueia com token/cancelInFlight/pending cancel). Garantir que não limpa pending em caminho feliz antes do reload refletir? Hoje faz `reload(); setPending(null);` — isso limpa o "cancelando" antes do reload chegar, podendo piscar "processando". Melhor: setar flash/pending null apenas depois? Mas reload é sync-dispatch que atualiza async. Ajuste seguro: manter `reload()` e limpar pending otimisticamente mas statusTag já vai cair para o estado real após reload; aceitável SE reload for rápido. Alternativa melhor: não limpar pending cancel aqui; deixar o refresh da season limpar quando o item sumir/estado mudar. Porém precisa não vazar pending. Decisão: ao sucesso, chamar reload() e setPending(null) SÓ DEPOIS de um pequeno await de next-tick não é bom. Mais simples: após sucesso fazer `reload();` e `setPending(null);` mas TAMBÉM setar um flash; o risco de piscar é pequeno. NÃO complique.
   - IMPORTANTE: confirmar que `cancelDownload` (API) é realmente chamado. Adicionar/ajustar teste.
7. Não mudar o fluxo de 2 cliques (é o padrão do projeto, com confirmação).

### B) Tag abaixo do nome do episódio
- `apps/web/src/tv/episode/episode-card/still/StillCard.tsx`: mover `<StatusTag display={display} />` para dentro de `<span className="tv-series-item-body">`, abaixo do `<span className="tv-series-item-title">`.
- Ajustar CSS se necessário para o tag ficar em bloco sob o título (pode precisar `display:block`/margem). Ver `tvSeries.css` regras de `.tv-series-status-tag`.

## Testes (regressão obrigatória, falha antes/passa depois)
- `apps/web/src/tv/episode/statusTag.test.ts` (criar se não existir, ou adicionar caso): confirming => tag "cancelando".
- `apps/web/src/tv/episode/EpisodeCard.test.tsx`: durante confirming o card tem `data-card-cancel-confirming=true` e é bloqueado (aria-disabled true, onClick não dispara play), e status mostra "cancelando". Durante cancel pending busy o ring/estado de perigo está aplicado (data-cancel-busy true) e play bloqueado.
- `apps/web/src/tv/episode/EpisodeCard.test.tsx`: tag renderiza dentro do body abaixo do título (o title vem antes do tag no DOM dentro de body).
- `apps/web/src/tv/series-screen/useEpisodeActions.test.ts`: garantir que cancelRow chama cancelDownload e seta pending cancel; e que activateRow/startWatch não rodam durante confirming (reforçar se faltar).
- Rodar testes focados desses arquivos.

## Critérios de aceite
- [ ] Durante confirmação de cancel (1º clique), o tag mostra "cancelando" (não "processando/baixando"), o card não dispara play (click/activate bloqueado), e o visual do botão não é "loading verde".
- [ ] Durante cancel em voo (2º clique), o tag mostra "cancelando", play bloqueado, botão em estado de loading perigo/vermelho.
- [ ] `cancelRow` chama `cancelDownload` (POST /queue/:id/cancel) e faz reload.
- [ ] Tag do episódio renderiza abaixo do nome do episódio (dentro do body, após o título).
- [ ] Testes focados passam; sem regressão nos testes existentes dos arquivos tocados.

## Não fazer
- Não mexer no backend/hub além de leitura investigativa.
- Não mudar o fluxo de 2 cliques.
- Não refatorar arquivos não relacionados.

## Resultado (preencher pelo executor)
- root cause: o 1º clique de cancelar só armava confirmação (`confirming`), sem `pending` de cancel; `statusTagOf` só emitia `cancelando` para `pending.action==='cancel'`, então o tag ficava `baixando/processando`. O CSS bloqueava pointer-events apenas em `data-card-cancel-busy='true'` (não em confirming), e o anel do botão usava progresso/accent verde durante a confirmação — visual de "loading verde". O `cancelRow` já chamava `cancelDownload` + reload; o risco de "não cancela" era de UX ambígua no passo 1/2. A tag era posicionada absoluta sobre a thumb, não no corpo sob o título.
- arquivos: `apps/web/src/tv/episode/statusTag.ts`, `apps/web/src/tv/episode/display.ts`, `apps/web/src/tv/episode/statusTag.test.ts`, `apps/web/src/tv/episode/episode-card/still/StillCard.tsx`, `apps/web/src/tv/episode/episode-card/still/buttons.tsx`, `apps/web/src/tv/episode/episode-card/still/info.tsx`, `apps/web/src/tv/episode/EpisodeCard.test.tsx`, `apps/web/src/tv/series-screen/useEpisodeActions.test.ts`, `apps/web/src/tv/tvSeries.css`, `docs/tasks/tv-cancel-polish.md`.
- testes: `cd apps/web && npx vitest run src/tv/episode/statusTag.test.ts src/tv/episode/EpisodeCard.test.tsx src/tv/series-screen/useEpisodeActions.test.ts` → 3 files passed, 104 tests passed. `cd apps/web && npx tsc --noEmit -p tsconfig.json` → ok.
- riscos: confirmação de download sem amostra/progresso conhecido agora não mostra anel giratório (progresso desconhecido vira sem anel) para evitar spinner na confirmação; busy real continua com spinner danger. Mudança de posição da tag afeta layout visual de todos os cards (fluxo no body) — validado por testes de estrutura, sem smoke visual manual aqui. Sem mudança de backend/hub.
