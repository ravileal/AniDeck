# Spec 23 — revisão independente da correção do 100%

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: reviewer separado, read-only. Não edite arquivo, não commite, não rode sandbox, não faça push/merge.

## Contrato

Auditar o fix de `fix/stall-at-100` como evidência: todo "passou" do executor deve ser medido por você. Veredito por item com `arquivo:linha` e números reais.

## Owner paths (somente leitura)

- Worktree `/home/ravi/projects/.worktrees/anime-tracker-stall-100`.
- `spec/20`, `spec/21`, `spec/22`, `TODO.md`, `git diff`.
- Logs em `/tmp/opencode/stall100-*.log`.

## Critério de aceite

1. `git diff` lido por inteiro: só `apps/api/src/queue/**`, `scripts/e2e-stall-100.sh`, `TODO.md` e specs 20–22; nenhuma mudança em hub/nginx/infra/web, nenhuma deleção fora do spec.
2. A recuperação acontece na leitura da fila, com throttle por hash e `isFinished` como helper único; sem duplicar decisão, sem republicar `download.completed`, sem recuperar `queued` ou linha pausada.
3. Teste de regressão não enfraquecido: você executou `queue.completion-recovery.spec.ts` e a suíte api, reportando contagens e duração; negativos e segunda leitura presentes.
4. E2E: você executou `bash scripts/e2e-stall-100.sh` uma vez (com os overrides já embutidos) e mediu ANTES/DURANTE/DEPOIS, contagens de import/evento, watchdog `paused` e reversão. Se o sandbox não subir, dar FAIL explícito com o motivo — não aceitar resumo do executor como prova.
5. Riscos cobertos: dupla importação (1 import), import incompleto (gate `found && complete|stopped@100`), corrida com completion retardatário (id/hash + no-op) — citar teste/`arquivo:linha`.
6. `node scripts/gate.sh` executado por você com `GATE: PASS` e contagem de etapas.

## Formato de saída

Tabela curta item → PASS/FAIL → evidência; veredito final de uma linha.
