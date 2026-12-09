# Spec 28 — trocar "processando" por "Iniciando download"

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree, logo após `spec/27`. TDD. Sem push, merge, deploy.

## Contrato

O operador diz que, antes do download começar, a tag do episódio mostra "processando", mas o correto é "Iniciando download". Trocar **apenas o texto** nos ramos de início de download, sem alterar a condição de evidência nem a tag de cancelamento.

Diagnóstico: literal em `apps/web/src/tv/episode/statusTag.ts:32` (sem amostra), `:35` (`preparing`), `:84` (pending download); duplicado em `apps/web/src/tv/episode/episode-card/service/tagOrb.ts:20,39` e `apps/web/src/tv/episode/episode-card/media-item/double-button/stateActionConfig.ts:106,112`. As duas fontes de tag precisam mudar juntas.

## Owner paths (escrita permitida)

- `apps/web/src/tv/episode/statusTag.ts` (somente os ramos de início; NÃO `:72-75` de cancelamento)
- `apps/web/src/tv/episode/episode-card/service/tagOrb.ts`
- `apps/web/src/tv/episode/episode-card/media-item/double-button/stateActionConfig.ts` (somente os ramos de início; não o de cancelamento)
- Testes: `apps/web/src/tv/episode/statusTag.test.ts`, `episode-card/service/facade.test.ts`, `EpisodeCard.test.tsx`, `TvSeriesPage.test.tsx`, `display.test.ts`, `rowVariants.test.tsx`.

## Ban-list

- Não mudar a tag de cancelamento, o texto de confirmação nem o anel — frente separada.
- Não mudar condições de veredito, CSS, backend, hub ou infra.
- Não enfraquecer asserções antigas que fixam 100% real; se um texto antigo precisar mudar, atualizar com justificativa.

## Critério de aceite (TDD)

1. **RED:** escrever/atualizar teste que espera "Iniciando download" no estado de início e executá-lo contra o código original, mostrando `FAIL` com texto encontrado "processando" — não erro de import.
2. ANTES: episódio com download solicitado e sem amostra (`queued`/`preparing`) → tag "Iniciando download"; asserção negativa: não contém "processando".
3. DURANTE: com amostra real → tag "baixando N%" (ou o texto de conclusão quando terminar), nunca "Iniciando download".
4. DEPOIS: cancelamento confirmado continua com o texto de cancelamento existente — asserção positiva de que nada mudou nesse ramo.
5. Negativos: `stalled`/`absent`/`arrived` e erro não são rotulados como "Iniciando download".
6. Texto extraído para uma única constante canônica, consumida pelas duas fontes de tag, sem duplicar literal.
7. Suíte web completa e `node scripts/gate.sh` com `GATE: PASS`, números reais.
8. `git diff --stat`/`git status --short` com só os arquivos autorizados; nenhum commit.

## Formato de saída

Curto: RED com trecho da falha, GREEN, suíte/gate com números e diff stat.
