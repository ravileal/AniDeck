Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de comecar.

# EPR — Review round 1 (FAIL) — findings a corrigir

Branch `fix/episode-playback-readiness` (base `f6f0f364` + `25a5d99a`). Corrigir os 2 Important e os 5 Minor antes do re-review. Atualizar TODO/spec com os numeros REAIS do visual (a alegacao 9 passed/3 skipped nao reproduz: reviewer mediu 8 passed/1 failed/3 skipped) e commits com paths explicitos.

## Important

1. **I-1 — `ready` engole `player_refused` (`apps/api/src/player/player.failures.ts:165-169`):**
   anti-regressao preserva `previous=ready` para qualquer falha != file_missing, inclusive `player_refused` (403/409/404). Resultado: `probeLibrarySubtitle` vira ok em memoria, `LibraryPlayback.filePlayback` devolve `enabled:true` com reason `player_refused...` e DB fica `ready`. Corrigir: preservar `ready` so em falha transitoria (`player_unreachable`); `player_refused` persiste `player_unavailable` com reason nomeado e `enabled:false`. Adicionar teste `ready + probe refused => player_unavailable/enabled:false`.

2. **I-2 — Spec visual do retry falha deterministicamente 1920x1080 (`tests/visual/playback-readiness.spec.ts:265-349`):**
   stub usa uma unica var global `releasePlayback` (:270,:301), que segura TODA requisicao `/playback` depois da primeira; o retry automatico de 400 ms de `useEpisodeData` dispara enquanto o teste segura resposta (screenshot 1920ms estoura timer), cria segunda requisicao pendente e sobrescreve `releasePlayback`; ao soltar so a errada resolve, `reverify` expira em 4s e o card fica `unanswered`. Corrigir: fila de resolvers pendentes + flag `released`: antes de liberar responder 502 na primeira e enfileirar as demais; `releasePlayback` marca `released=true` e resolve TODAS as pendentes; depois de `released` responder imediatamente `playable`. Reexecutar a spec nos 4 projetos, garantir determinismo (print estavel bytes) e regenerar/commitar prints.

## Minor

- **M-1:** `apps/web/src/tv/episode/statusTag.ts:46-50` e `stateActionConfig.ts:166,172` mostram tag “player indisponivel” para `file_missing`/`no_file` com hasFile=true. Escolher tag por reason (`file_missing`/`no_file` => tag de arquivo ausente) + teste de render/componente.
- **M-2:** `apps/web/src/tv/episode/display.ts:106-117` `spokenState` nao inclui acao de retry para `unanswered`; incluir “Tentar de novo <codigo>”/“Verificar playback de <codigo>” no aria-label e testar.
- **M-3:** `apps/api/src/player/player.probes.ts:207-231` `recordVerdict` grava/busca por realpath canonico; fallback `identity.path !== path` e morto e verdict se perde se `episode_files.path` usa caminho configurado nao canonico (symlink). Persistir/consultar pela linha do episodio ou path candidato original, remover fallback morto, teste com raiz de biblioteca em symlink.
- **M-4:** `resolveStoredFileVerdict` (`apps/api/src/player/player.probes.ts:69-77`, `apps/api/src/series/series.read.ts:65,102-112`) ignora `playbackConfigured`; verdict `ready` persistido com `PLAYER_ENABLED=0`/`PLAYER_URL` vazio continua `ready/imported` embora `/playback` responda enabled:false/503. Passar config e tratar ready sem playback configurado como `unverified`/nao-ready; teste de config alterada.
- **M-5:** `apps/web/src/tv/focus/series/watch.ts:20-27` compara tokens exatos; note real 403 e `player_refused:outside_library` (`player.failures.ts:223`), nao casa `player_refused`; `filePlayback.ts:60-67` (`reasonCodeOf`) devolve token com sufixo. Normalizar prefixo/token e testar `reason: library_file,player_refused:outside_library`.

## Re-aceite

- RED->GREEN para I-1/I-2 e minors; `nx test api`, `nx test web`, `node scripts/gate.sh`, `node scripts/contract-drift.mjs --strict`, e `pnpm visual`/spec visual nos 4 projetos com numeros reais e print estavel.
- Nenhum teste antigo afrouxado; sem merge/push/deploy; sem tocar producao/Docker real/checkout principal sujo.


## Resolução (executor, medido)

- **I-1** corrigido em `apps/api/src/player/player.failures.ts` (só `player_unreachable` preserva `ready`; `player_refused` grava `player_unavailable/player_refused`) — teste em `apps/api/test/importer/playback-readiness.spec.ts` RED→GREEN.
- **I-2** corrigido em `tests/visual/playback-readiness.spec.ts` (fila de resolvers + `released`, screenshots `animations:'disabled'` + fontes/rAF); 3 rodadas 9 passed/3 skipped com prints byte-idênticos (hashes em `spec/58-episode-playback-readiness.md`).
- **M-1..M-5** corrigidos e testados (detalhes e números em `spec/58-episode-playback-readiness.md` §Review round 1 e `TODO.md`).
- Suítes: API 2099 passed/1 skipped (175 arquivos: 174 passed/1 skipped); web 1526 passed (102 arquivos); gate `GATE: PASS` 8/10; contract-drift strict 0 new; visual 9 passed/3 skipped nos 4 projetos; disco `/home` mínimo observado 26.36M KiB livres (piso 11.0M).
