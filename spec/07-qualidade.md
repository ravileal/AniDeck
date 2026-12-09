# Spec 07 — eliminar regressão de quality

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree, contínuo ao `spec/05` e `spec/06`.

## Contrato

Fazer `node scripts/gate.sh` chegar a `GATE: PASS`, sem enfraquecer o teste de regressão nem alterar o comportamento corrigido. O gate já passou lint, format, vendor, typecheck e test; a única falha é `quality` com nove violações:

- `apps/web/src/tv/episode/EpisodeCard.test.tsx`: complexity 11 > baseline 10, cognitive 5 > 2, depth 2 > 1, statements 39 > 19.
- `apps/web/src/tv/episode/state.ts`: lines 324 > 317, functionLines 40 > 32, complexity 15 > 12, cognitive 9 > 7, statements 14 > 10.

## Owner paths (escrita permitida)

- `apps/web/src/tv/episode/state.ts`
- `apps/web/src/tv/episode/EpisodeCard.test.tsx`
- Novo helper de teste, se necessário: `apps/web/src/tv/episode/episodeProgressFixture.ts` (somente leitura de fixture e construção da amostra; sem lógica de produção).
- Novo módulo de produção, se necessário: `apps/web/src/tv/episode/sampledDownloadStep.ts` (decisão de progresso amostrado, consumindo `ringPercent` de `api/transfer` como fonte canônica).

## Ban-list

- Não alterar `quality-baseline.json`, limites, tolerâncias ou scripts de gate.
- Não usar `it.skip`, `test.todo`, esconder asserções ou trocar a amostra gravada por valor inventado.
- Não mudar CSS, `row.ts`, `slotSpec.ts`, `transfer*.ts`, `api/transfer.ts`.
- Não commitar, fazer merge ou push.

## Critério de aceite

1. O comportamento continua idêntico ao GREEN: com veredito `moving`/`stalled` e percentual em fase `queued`/`preparing`, o botão recebe `data-download-progress`; sem amostra, continua spinner sem atributo.
2. O teste de regressão mantém amostra real de `download.progress.json`, ANTES/DURANTE/DEPOIS e asserção positiva e negativa. Se o corpo longo do teste for extraído, o helper fica em arquivo separado e o teste continua legível e verificável.
3. `node scripts/gate.sh` executado do início ao fim em `GATE: PASS` — trazer a linha final exata e os comandos que rodaram antes dela.
4. `pnpm -s format:check` limpo e `git diff --stat` com os arquivos autorizados.
5. Nenhuma decisão de progresso duplicada: `ringPercent` permanece a fonte canônica do percentual; o estado/new helper só consome o veredito.

## Formato de saída

Curto: arquivos alterados, o que foi extraído/consolidado, linha final do gate com duração se disponível, e diff stat. Não declarar sucesso sem a linha `GATE: PASS` medida.
