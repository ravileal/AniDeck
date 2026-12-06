Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# TV status priority + cancel race

## Contexto
Main em `fbb44c1`. Pedidos do usuário:
1. Status de baixando tem prioridade vs status de processando.
2. Status de cancelamento tem prioridade vs status de processando. (já existe, não regredir)
3. Ao começar a baixar, o status deve sair de "pronto pra baixar" e ir para "processando" ou "baixando", depende do estado real. Normalmente processando e depois baixando.
4. Ao começar o cancelamento, o card todo deve ficar bloqueado mesmo que o download termine. Se o download terminar enquanto ainda está cancelando, devemos remover o EP.

## O que fazer

### A) Status tag (front)
Arquivo: `apps/web/src/tv/episode/statusTag.ts` (+ teste `statusTag.test.ts`)
- Prioridade: removendo > cancelando (pending cancel OU confirming) > falhou > em voo (baixando/processando) > settled.
- "baixando" tem prioridade sobre "processando": se o estado é `downloading` com percent conhecido/movendo, mostrar `baixando N%` (ou `baixando` se sem percent mas transfer moving). Só mostrar `processando` quando não há evidência de bytes/percent (queued/preparing/sem amostra). Ajustar `inFlightTag` para: quando kind downloading e (transfer.kind === 'moving' OU percent > 0) => `baixando ${percent}%` (percent 0..100). Quando não há evidência => `processando`.
- Download pending (action download, phase queuing/waiting, não erro) deve tirar o card de "pronto para baixar" e mostrar "processando" imediatamente. Adicionar esse caso em `statusTagOf`: se pending é download (não error) e não está cancelando/removendo/falhou, retornar `processando` (a menos que o estado real já seja `baixando` com evidência, que tem prioridade maior que processando? usuário disse "baixando tem prioridade vs processando" — então se já está baixando de verdade, manter baixando; se só começou, processando).
- Confirmar que cancelando continua acima de processando/baixando.

### B) Bloqueio do card durante cancelamento (front)
Arquivos: `apps/web/src/tv/series-screen/useEpisodeActions.ts`, `apps/web/src/tv/episode/episode-card/still/StillCard.tsx`, testes.
- Já bloqueia por `cancelOwnsCard` (confirming/busy) e `cancelInFlight`/token. Manter.
- Garantir que quando o cancel está em voo, um refresh que traga o episódio como `downloaded` não "desbloqueie" visualmente antes do cancel terminar: enquanto `pending.action==='cancel'` estiver ativo (ou inFlight), o card permanece bloqueado. O `StillCard` já bloqueia quando `cancelBusy`/confirming; ok. O `activateRow`/`startWatch` já bloqueiam por `cancelOwns`. Ok.
- Caso de corrida: cancel em voo e o download termina no servidor (item vira imported/downloaded). O front chama cancel API; se API retornar 409 not_cancellable por já estar terminal/imported, o front deve tratar como "cancelamento venceu pela conclusão" => remover o arquivo do episódio (DELETE /api/v1/series/:id/episodes/:season/:number/file ou endpoint equivalente) e então reload, em vez de mostrar erro. Isso cumpre "se o download terminar enquanto ainda tá cancelando devemos remover o EP".
- Implementar no `cancelRow`: ao receber erro com code `not_cancellable` (ou `wrong_state` equivalente de cancel), se o episódio tem id, chamar remoção de arquivo do episódio (usar API existente de delete episode file; ver `apps/web/src/api/`), depois reload, setPending(null), flash "Download cancelado". Se a remoção falhar, mostrar erro claro.
- Não remover arquivo se o cancelamento foi rejeitado por outro motivo relevante sem evidência de conclusão.

### C) Backend (somente se necessário)
- Preferir resolver no front (B). Não mudar semântica do cancel no backend a menos que necessário. Se optar por backend: aceitar cancel idempotente quando item já imported mas ainda queremos remover arquivo — mas cuidado para não apagar arquivo errado. Melhor no front: detectar 409 not_cancellable e executar delete do arquivo do episódio.

## Testes (regressão obrigatória)
- `statusTag.test.ts`: baixando tem prioridade sobre processando (downloading com percent>0/moving => baixando; sem evidência => processando). pending download queuing => processando. cancelando (confirming/pending cancel) > baixando/processando.
- `useEpisodeActions.test.ts`: cancel em voo + API retorna 409 not_cancellable => chama delete do arquivo do episódio e reload (não deixa erro "não foi possível cancelar" como estado final). Sucesso normal de cancel continua igual.
- Ajustar/estender testes existentes conforme necessário.

## Critérios de aceite
- [ ] Ao iniciar download, status sai de "pronto para baixar" para "processando" (e depois "baixando" quando houver evidência).
- [ ] "baixando" tem prioridade sobre "processando" quando há evidência de bytes/percent.
- [ ] "cancelando" tem prioridade sobre "processando/baixando".
- [ ] Durante cancelamento (confirmando ou em voo) o card fica bloqueado; se o download terminar durante cancelamento em voo e API responder not_cancellable, o app remove o EP e recarrega (sem erro残留).
- [ ] Testes focados passam.

## Resultado
- root cause: `statusTagOf` não priorizava evidência real de download (`percent>0`) e não promovia `pending download` (queuing/waiting) para `processando`, deixando o card em "pronto para baixar". No cancelamento, quando o download terminava durante o cancel em voo a API respondia `not_cancellable` e o front ficava só com erro, sem honrar a intenção de cancelar/remover o arquivo concluído.
- arquivos: `apps/web/src/tv/episode/statusTag.ts`, `apps/web/src/tv/episode/statusTag.test.ts`, `apps/web/src/tv/series-screen/useEpisodeActions.ts`, `apps/web/src/tv/series-screen/useEpisodeActions.test.ts`, `docs/tasks/tv-cancel-race-and-status.md`.
- testes: `pnpm --filter @ravileal/anime-tracker-web exec vitest run src/tv/episode/statusTag.test.ts src/tv/series-screen/useEpisodeActions.test.ts` → 2 arquivos, 19 testes, todos passando.
- riscos: a corrida cobre `not_cancellable`/`wrong_state`; se o backend passar a usar outro código para "já terminal", o fallback volta a mostrar erro (mas não apaga arquivo indevido). Não houve mudança de backend/hub.
