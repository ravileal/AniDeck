# Spec 06 — `target_exists` precisa ser limpo no DELETE

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contrato

O log real do anime2 mostra `import ... failed: target_exists`, e o próximo `POST /watch` devolve `409 release_blocked: target_exists`. Duas falhas de contrato:

1. `series.removal.episode.queue.ts:88-98` e `series.removal.support.ts:72-83` chamam `unblockSeries(seriesId, 'target_exists')` dentro de `try/catch` que só loga. O DELETE responde 204 mesmo quando a limpeza do blocklist falhou — o release continua bloqueado.
2. `series.removal.paths.ts:135-140` trata `ENOENT` como removido e `series.removal.episode.ts:75-87` (`assertFileGone`) confere só o banco, não o disco. O arquivo físico pode permanecer enquanto `has_file=0`, alimentando o `target_exists` na próxima importação.

1. A limpeza do blocklist precisa ser parte da transação do DELETE: se `unblockSeries` falhar, a operação não pode reportar sucesso. Escolha a forma de menor risco (propagar erro antes do 204, ou incluir na transação) e justifique no commit.
2. `assertFileGone` precisa provar a ausência no disco, não só no banco — ou, se o arquivo estiver ausente mas o blocklist ainda marcado, limpar o blocklist de qualquer forma. `ENOENT` é caso de sucesso, não de falha; o que não pode acontecer é responder 204 com arquivo presente e blocklist sujo.
3. O texto `release_blocked: target_exists` continua sendo a resposta honesta enquanto o bloqueio existe — não disfarce o erro.
4. Não mudar o contrato do `POST /watch` (200 com playback quando há arquivo) nem o do DELETE (204 no sucesso).

## Owner paths

- `apps/api/src/series/series.removal.episode.queue.ts`
- `apps/api/src/series/series.removal.support.ts`
- `apps/api/src/series/series.removal.paths.ts`
- `apps/api/src/series/series.removal.episode.ts`
- `apps/api/src/series/series.service.ts`
- `apps/api/src/queue/grab.service.ts`
- testes `*.spec.ts` correspondentes em `apps/api/src/series/**` e `apps/api/src/queue/**`

## Ban-list

- `apps/web/**`
- `packages/**`
- `docs/**`

## Critério de aceite

- Teste falhando antes e passando depois: `unblockSeries` rejeita → `deleteEpisodeFile` **não** resolve como sucesso (erro propagado), blocklist mantém/limpa conforme a decisão, sem 204 falso.
- Teste cobrindo `ENOENT` como sucesso e arquivo físico presente como falha, com asserção positiva e negativa.
- Teste confirmando que `409 release_blocked: target_exists` só aparece enquanto o bloqueio existe e desaparece após DELETE bem-sucedido.
- `node scripts/gate.sh` → `GATE: PASS` com número real.
- UM commit em `fix/target-exists`, mensagem convencional, `git add` explícito, `git status` limpo.
