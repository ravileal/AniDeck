# 67 — AniDeck /play atualiza o player vendorizado para 0.6.19

Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Problema
O host já roda `ghcr.io/ravileal/liveplay:v0.6.19` (health `v0.6.19`, healthy), com a correção
de seek além do trecho produzido (demanda `POST .../hls/seek`), mas o AniDeck embute o bundle npm
`@ravileal/liveplay-player` vendorizado em `vendor/liveplay-player-0.6.18.tgz`. O navegador que
abre `/play` continua executando o player 0.6.18, então avançar além do trecho carregado segue
travado mesmo com o player 0.6.19 no ar. O `scripts/check-vendored-player.mjs` (passo
`vendor:check` do gate) existe para pegar essa deriva.

O fix está no commit de release `8c86d83a8ebbe2ecbc690bcdfa8a3cea7336d6d0` do liveplay
(`VERSION`/`packages/player-ui/package.json` em `0.6.19`, `CONTRACT` 1).

## Contrato
1. **Tarball vendorizado 0.6.19**:
   - gerar `vendor/liveplay-player-0.6.19.tgz` a partir do commit `8c86d83` do liveplay (extrair
     com `git archive 8c86d83` para um diretório temporário fora do repo, ex.:
     `/tmp/opencode/liveplay-pack-0619`, e usar
     `PLAYER_REPO=/tmp/opencode/liveplay-pack-0619 ESBUILD_BIN=/home/ravi/projects/couple-finance/node_modules/.bin/esbuild node scripts/vendor-player.mjs 0.6.19`);
   - o tarball deve conter `package/package.json` com `"version": "0.6.19"` e
     `package/dist/player-ui.js`/`player-ui.css` com sha256 idênticos aos de
     `/home/ravi/projects/liveplay/packages/player-ui/dist/` (build reproduzível a partir de
     `8c86d83`);
   - remover `vendor/liveplay-player-0.6.18.tgz` no mesmo commit (README do `vendor/`: o nome
     carrega a versão). Não tocar nos tarballs históricos 0.3.x/0.6.3/0.6.10.
   - não editar à mão `dist/player-ui.js`, `dist/player-ui.css`, `src/` do player nem o checkout
     `/home/ravi/projects/liveplay`.
2. **Dependência e lockfile**:
   - `apps/web/package.json`: `"@ravileal/liveplay-player": "file:../../vendor/liveplay-player-0.6.19.tgz"`;
   - atualizar `pnpm-lock.yaml` pelo install do pnpm (sem edição manual), de modo que
     `pnpm install --frozen-lockfile` passe na worktree e o lock aponte para o tarball 0.6.19 com
     a nova integridade.
3. **Docs e TODO**:
   - `docs/conformance.md`: atualizar a linha que cita o player vendorizado `0.6.18` para `0.6.19`;
   - `docs/contracts.md` §Player UI library: atualizar o exemplo do artefato atual para
     `vendor/liveplay-player-0.6.19.tgz`;
   - `TODO.md`: adicionar `# Task 11: Vendorizar player 0.6.19 no AniDeck (spec 67)` com os passos
     e provas medidas, status atualizado na mesma ação.
4. **Provas medidas**:
   - **RED (antes do bump)**: `PLAYER_REPO=/home/ravi/projects/liveplay VENDOR_STRICT=1 pnpm -s vendor:check`
     falha nomeando `0.6.18` vendorizado vs `0.6.19` do checkout; registrar saída/exit code.
   - **GREEN**: `PLAYER_REPO=/home/ravi/projects/liveplay VENDOR_STRICT=1 pnpm -s vendor:check`
     passa; `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 pnpm -s conformance`
     passa; `pnpm install --frozen-lockfile` passa;
     `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 node scripts/gate.sh` imprime
     `GATE: PASS` (anotar passos verdes/skip e contagens de teste; `visual` é opt-in).
   - **Build web**: `pnpm -s exec nx run web:build` e provar no bundle
     `apps/web/dist/assets/*.js` que o hash é diferente de `index-BSEkdyKb.js` (0.6.18) e que o
     bundle novo contém o endpoint `/hls/seek` do player 0.6.19 (string presente em
     `player-ui.js` 0.6.19 e ausente em 0.6.18); não commitar `apps/web/dist`.
   - `git diff --check` limpo.

## Owner paths
- `vendor/liveplay-player-0.6.19.tgz` (novo)
- `vendor/liveplay-player-0.6.18.tgz` (removido)
- `apps/web/package.json`
- `pnpm-lock.yaml`
- `docs/conformance.md`
- `docs/contracts.md`
- `spec/67-vendor-player-0.6.19.md`
- `TODO.md`

## Ban-list
- Não alterar código-fonte (`apps/web/src/**`, `apps/api/**`, `packages/**`), testes nem
  `scripts/**`; `apps/web/src/player/liveplay-player.d.ts` só muda se a API pública do player
  tiver mudado (não mudou entre 0.6.18 e 0.6.19).
- Não alterar `/home/ravi/projects/liveplay` (usar arquivo temporário para o pack); não tocar em
  outras worktrees do AniDeck.
- Não fazer push, merge, deploy, tag, nem acionar pipeline.
- Não usar `git add -A`; commit com caminhos explícitos.

## Critério de aceite
- Worktree `/home/ravi/projects/.worktrees/AniDeck-player-0619` (branch `fix/vendor-player-0619`
  acima de `031a2aa4`) limpa, com um único commit novo contendo apenas os owner paths.
- Tarball novo com versão interna `0.6.19` e hashes de `dist/player-ui.js`/`player-ui.css` iguais
  aos do liveplay `8c86d83`; tarball 0.6.18 removido; lockfile coerente.
- RED/GREEN medidos e citados no relatório e na seção de resultado do spec, com contagens e
  saída do gate; bundle web construído com o endpoint `/hls/seek` e hash novo.
- Relatório cita hash do commit, hashes sha256 do tarball/dist, provas RED/GREEN e
  `git show --stat`.

## Resultado (medido)

### RED (antes do bump)
- `PLAYER_REPO=/home/ravi/projects/liveplay VENDOR_STRICT=1 pnpm -s vendor:check` → exit **1**:
  `vendor:check FAIL: web vendors the player 0.6.18 but the liveplay checkout is at 0.6.19.`
- 0.6.18 vendorizado: tarball sha256 `9f172caee0341ede21c910b591a6a9e60c74f61594ba3a0f5669480e44221f3f`,
  `player-ui.js` `24857c85676e711ef8e3ac6dfa940f73cfa3bb4be5975c1ff2e3973510d4cf3f`,
  `player-ui.css` `406d51c7ef73496d03e3547244c93a2c4939a11d0086212ba4a131ef3814cfc0`,
  0 ocorrências de `/hls/seek`.

### Tarball 0.6.19
- Gerado de `git archive 8c86d83` do liveplay em `/tmp/opencode/liveplay-pack-0619` com
  `PLAYER_REPO=... ESBUILD_BIN=/home/ravi/projects/couple-finance/node_modules/.bin/esbuild node scripts/vendor-player.mjs 0.6.19`.
- `vendor/liveplay-player-0.6.19.tgz` sha256 `d374092d814cdd8f9171e77c542f81ab91e4ce519687313cd2975a402c95ff4b`;
  `package/package.json` interno `"version": "0.6.19"`.
- Dist no tarball idêntico ao liveplay `8c86d83`:
  `player-ui.js` `b64a2281753b68584ce6fd11e0dfb59304f1c798b8a2eaa2e61acca3b1512e98`,
  `player-ui.css` `406d51c7ef73496d03e3547244c93a2c4939a11d0086212ba4a131ef3814cfc0`;
  2 ocorrências de `/hls/seek` no JS (rotas `local` e `torrents`).
- `vendor/liveplay-player-0.6.18.tgz` removido; históricos 0.3.x/0.6.3/0.6.10 intactos.

### GREEN
- `PLAYER_REPO=/home/ravi/projects/liveplay VENDOR_STRICT=1 pnpm -s vendor:check` → exit **0**:
  `vendor:check ok: player 0.6.19 vendored matches the checkout`.
- `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 pnpm -s conformance` → exit **0**:
  `12 item(ns) — 12 provado, 0 entregue-sem-medicao, 0 pendente`; `CONFORMANCE: PASS`.
- `pnpm install --frozen-lockfile` → exit **0** (`Lockfile is up to date`); lock aponta
  `file:vendor/liveplay-player-0.6.19.tgz` versão `0.6.19` com integridade nova.
- `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 node scripts/gate.sh` → exit **0**,
  stdout `GATE: PASS`; **8/10** steps verdes (`lint`, `format:check`, `vendor:check`, `typecheck`,
  `quality`, `conformance`, `contracts` com 10 suítes, `test`); skips: `player-contract` (player
  down) e `visual` (opt-in). Testes por projeto: domain 7/51, event-hub 6/39, indexers 29/832
  (1 skipped), api 189/2289 (1 skipped), web 104/1548.

### Build web
- `pnpm -s exec nx run web:build` → exit **0**; bundle `apps/web/dist/assets/index-WigYjfr6.js`
  (1,148.50 kB, sha256 `f2c0a87cb0c33b7575e17f719cc1691fe5d689863b07bae5848e71202747c192`),
  diferente de `index-BSEkdyKb.js` (0.6.18, ausente do dist), com **2** ocorrências de `/hls/seek` (rotas `local` e `torrents`);
  `apps/web/dist` não versionado.
- `git diff --check` limpo (exit 0).

### Deploy e produção (medido)
- Merge na `main` e push em `origin/main`: `git -C /home/ravi/projects/AniDeck ls-remote origin main` =
  `7d760598714e6829491402511eb40f706504f18e` (`refs/heads/main`).
- Pipeline `anideck` run **1171** (`input.commit` = `7d760598…`, status `succeeded`) com estágios
  `checkout`, `gates`, `build` e `deploy` todos `exit 0`; saída do `deploy`:
  `deploy: recreated 6dec99cbd68b` e artefato
  `ANIME_IMAGE=anime-tracker-api:local local_id=sha256:6dec99cbd68b282f93fd092b2ddef797f73bb4c8eeb2a44973d141c673dfca97`
  (antes `sha256:595dcc2eeac5…`).
- Container `anime2-anideck`: `running`/`healthy`, `RestartCount` 0, imagem
  `sha256:6dec99cbd68b282f93fd092b2ddef797f73bb4c8eeb2a44973d141c673dfca97`.
- `curl http://anideck.ravipc-cachy.local/health` → HTTP 200, `{"status":"ok","db":"ok","hub":"ok",...}`.
- `/play` em produção referencia `/assets/index-WigYjfr6.js`; JS baixado de produção com sha256
  `f2c0a87cb0c33b7575e17f719cc1691fe5d689863b07bae5848e71202747c192`, **2** ocorrências de
  `/hls/seek` e **0** de `mostrando a legenda original`.
- `curl http://player.localhost/api/health` → HTTP 200, `{"ok": true, "version": "v0.6.19", "contract": 1}`.
