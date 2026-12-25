# 70 — AniDeck /play: player vendorizado 0.6.20 e corpo de POST no proxy /player

Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Problema
O host já roda `ghcr.io/ravileal/liveplay:v0.6.20` com a correção do anel durante a reprodução
(`seekPending` não força mais loading com o vídeo tocando, latches obsoletos são limpos), mas o
AniDeck ainda embute o bundle `@ravileal/liveplay-player` vendorizado 0.6.19 em
`vendor/liveplay-player-0.6.19.tgz`. O navegador em `/play` continua executando o player 0.6.19.

Além disso, o proxy `/player/*` (`PlayerProxyMiddleware`) perde o corpo de todo POST: o parser de
JSON do Nest roda antes do middleware e drena o stream, então `req.pipe(upstream)` nunca termina a
requisição upstream. O `POST /api/local/hls/seek` chega vazio ao player e responde 400 em repetição,
mantendo o `seekPending` preso e o anel ligado na 0.6.19 (e o cliente HTTP do navegador pendurado).

O fix do player está no commit de release `11fb198cc865a795d6dbce23352447209546b8f4` do liveplay
(`VERSION`/`packages/player-ui/package.json` em `0.6.20`, `CONTRACT` 1).

## Contrato
1. **Tarball vendorizado 0.6.20**:
   - gerar `vendor/liveplay-player-0.6.20.tgz` a partir de `11fb198` do liveplay (extrair com
     `git archive 11fb198` para `/tmp/opencode/liveplay-pack-0620` e rodar
     `PLAYER_REPO=/tmp/opencode/liveplay-pack-0620 ESBUILD_BIN=/home/ravi/projects/couple-finance/node_modules/.bin/esbuild node scripts/vendor-player.mjs 0.6.20`);
   - o tarball contém `package/package.json` com `"version": "0.6.20"` e
     `package/dist/player-ui.js`/`player-ui.css` com sha256 idênticos aos do liveplay `11fb198`;
   - remover `vendor/liveplay-player-0.6.19.tgz` no mesmo commit; históricos 0.3.x/0.6.3/0.6.10
     intactos; não editar `dist`/`src` à mão nem o checkout `/home/ravi/projects/liveplay`.
2. **Dependência e lockfile**:
   - `apps/web/package.json`: `"@ravileal/liveplay-player": "file:../../vendor/liveplay-player-0.6.20.tgz"`;
   - `pnpm-lock.yaml` atualizado pelo install do pnpm (sem edição manual), com
     `pnpm install --frozen-lockfile` passando.
3. **Proxy `/player` encaminha o corpo**:
   - novo `apps/api/src/player/player.proxy-body.ts` com `forwardRequestBody(req, upstream)`:
     reenvia `req.rawBody` quando existe (bytes capturados por `rawBodyOptions`), encerra o upstream
     quando o stream já terminou sem `rawBody`, e só faz `req.pipe(upstream)` em requisições não
     parseadas;
   - `player.proxy.ts` chama o helper no lugar de `req.pipe(upstream)`, mantendo GET/streaming,
     headers, query e status;
   - regressão `apps/api/src/player/player.proxy-body.spec.ts` monta `express.json` com `verify`
     gravando `rawBody` antes do middleware (ordem de produção), faz `POST
     /player/api/local/hls/seek` com JSON e exige 200, resposta do upstream e corpo idêntico
     recebido; antes do fix o teste falha por timeout de 1500 ms.
4. **Docs e TODO**:
   - `docs/conformance.md`: linha 10 cita o player vendorizado `0.6.20`;
   - `docs/contracts.md` §Player UI library: exemplo aponta `vendor/liveplay-player-0.6.20.tgz` e
     documenta que o proxy `/player` encaminha também o corpo da requisição;
   - `TODO.md`: adicionar `# Task 14: Player vendorizado 0.6.20 e corpo de POST no proxy (spec 70)`
     com passos e provas medidas.
5. **Provas medidas**:
   - RED `vendor:check` antes do bump; RED do teste de POST (timeout) antes do fix;
   - GREEN `vendor:check`, `conformance`, `pnpm install --frozen-lockfile`, gate `GATE: PASS`;
   - build web novo com o fix 0.6.20 (`tickPos` 0 no 0.6.19 e presente no bundle novo);
   - `git diff --check` limpo.

## Owner paths
- `vendor/liveplay-player-0.6.20.tgz` (novo)
- `vendor/liveplay-player-0.6.19.tgz` (removido)
- `apps/web/package.json`
- `pnpm-lock.yaml`
- `apps/api/src/player/player.proxy.ts`
- `apps/api/src/player/player.proxy-body.ts` (novo)
- `apps/api/src/player/player.proxy-body.spec.ts` (novo)
- `docs/conformance.md`
- `docs/contracts.md`
- `spec/70-vendor-player-0.6.20.md`
- `TODO.md`

## Ban-list
- Não alterar `apps/web/src/**`, `packages/**`, `scripts/**` nem `quality-baseline.json`; não
  tocar em outras worktrees nem no checkout `/home/ravi/projects/liveplay`.
- Não usar `git add -A`; commit com caminhos explícitos.
- Deploy/push somente pela pipeline do hub; sem build/compose manual em produção.

## Critério de aceite
- Worktree `/home/ravi/projects/.worktrees/AniDeck-player-0620` (branch `fix/vendor-player-0620`
  acima de `091a4131`) limpa, com commit explícito contendo apenas os owner paths.
- Tarball 0.6.20 com versão interna `0.6.20` e hashes de `dist` iguais ao liveplay `11fb198`;
  tarball 0.6.19 removido; lockfile coerente.
- POST JSON pelo proxy `/player` chega ao upstream com os bytes exatos e retorna a resposta; teste
  de regressão falha antes do fix e passa depois.
- Gate `GATE: PASS`, bundle web novo com o fix 0.6.20, `git diff --check` limpo.
- Deploy pela pipeline `anideck` (gated, `ref=main`) e verificação em produção.

## Resultado (medido)

### RED (antes do fix)
- `PLAYER_REPO=/home/ravi/projects/liveplay VENDOR_STRICT=1 pnpm -s vendor:check` → exit **1**:
  `vendor:check FAIL: web vendors the player 0.6.19 but the liveplay checkout is at 0.6.20.`
- Teste de regressão do POST (na época em `player.proxy.spec.ts`, com `express.json` + `rawBody`
  antes do middleware) → exit **1**, `1 failed | 5 passed (6)`, falha
  `Response timeout of 1500ms exceeded` (o upstream nunca recebia corpo nem fim).

### Tarball 0.6.20
- Gerado de `git archive 11fb198` do liveplay em `/tmp/opencode/liveplay-pack-0620` com
  `ESBUILD_BIN=/home/ravi/projects/couple-finance/node_modules/.bin/esbuild node scripts/vendor-player.mjs 0.6.20`.
- `vendor/liveplay-player-0.6.20.tgz` sha256
  `9cd405035aff6efa5ef5ce9233eef004ef84056967f56829cd21f33cb7da07b1`;
  `package/package.json` interno `"version": "0.6.20"`.
- Dist no tarball idêntico ao liveplay `11fb198`:
  `player-ui.js` `0a8a13f44ae848f8c69a7119e253ce1184a9a8c6231e0c283182e0a7722f9cf6`,
  `player-ui.css` `406d51c7ef73496d03e3547244c93a2c4939a11d0086212ba4a131ef3814cfc0`;
  `tickPos` 0 ocorrências no 0.6.19 e 4 no 0.6.20.
- `vendor/liveplay-player-0.6.19.tgz` removido; históricos 0.6.3/0.6.10/0.3.x intactos.

### GREEN (local)
- `PLAYER_REPO=/home/ravi/projects/liveplay VENDOR_STRICT=1 pnpm -s vendor:check` → exit **0**:
  `vendor:check ok: player 0.6.20 vendored matches the checkout`.
- `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 pnpm -s conformance` → exit **0**:
  `12 item(ns) — 12 provado, 0 entregue-sem-medicao, 0 pendente`; `CONFORMANCE: PASS`.
- `pnpm install --frozen-lockfile` → exit **0**; lock aponta
  `file:vendor/liveplay-player-0.6.20.tgz` versão `0.6.20` com integridade nova.
- Testes do proxy: `src/player/player.proxy.spec.ts` + `src/player/player.proxy-body.spec.ts` →
  exit **0**, 2 arquivos, 6 testes.
- `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 node scripts/gate.sh` → exit **0**,
  `GATE: PASS`, **8/10** steps verdes (`lint`, `format:check`, `vendor:check`, `typecheck`,
  `quality`, `conformance`, `contracts`, `test`); skips `player-contract` (player down) e `visual`
  (opt-in). Testes: domain 7/51, event-hub 6/39, indexers 29/832 (1 skip), api 190/2290 (1 skip),
  web 105/1577. Quality sem alterar `quality-baseline.json` (arquivo do proxy extraído para manter
  as métricas dentro do baseline).
- Build web: `pnpm -s exec nx run web:build` → exit **0**, bundle
  `apps/web/dist/assets/index-BqjFRQq0.js` (sha256
  `452c62ce8f838e64cbe73a260e8326e3d464493b5ccb72721e905c30632ce439`), 2 ocorrências de
  `/hls/seek` e 4 de `tickPos` (0 no 0.6.19); `apps/web/dist` não versionado.
- `git diff --check` limpo (exit 0).

### Deploy e produção (medido)
- Merge fast-forward na `main` e push: `git ls-remote origin main` =
  `beb00654fb8ef41dfd95030104627a08d316e967`.
- Pipeline `anideck` run **1177** (`input.mode=gated`, `input.ref=main`, status `succeeded`) com
  estágios `checkout`, `gates`, `build` e `deploy` todos `exit 0`; `deploy: recreated 82e92aef6ff0`
  e artefato `ANIME_IMAGE=anime-tracker-api:local local_id=sha256:82e92aef6ff04d19c5d33a6bba1cd9ed9268f76ec67aa16264a15a391f4b9a5d`
  (antes `sha256:d1007b775ad9…`).
- Container `anime2-anideck`: `running`/`healthy`, `RestartCount` 0, imagem
  `sha256:82e92aef6ff04d19c5d33a6bba1cd9ed9268f76ec67aa16264a15a391f4b9a5d`.
- `curl http://anideck.ravipc-cachy.local/health` → HTTP 200, `{"status":"ok","db":"ok","hub":"ok",...}`.
- `/play` em produção referencia `/assets/index-BqjFRQq0.js`; JS baixado de produção com sha256
  `452c62ce8f838e64cbe73a260e8326e3d464493b5ccb72721e905c30632ce439`, 2 ocorrências de
  `/hls/seek` e 4 de `tickPos`.
- `POST http://anideck.ravipc-cachy.local/player/api/local/hls/seek?ref=<ref>` com
  `{"seconds":123}` → HTTP **200** `{"ok": true}`; log do player registrou `POST /api/local/hls/seek ... 200`
  vindo do container do AniDeck e **0** respostas 400 desde o restart; `http://player.localhost/api/health`
  → `{"ok": true, "version": "v0.6.20", "contract": 1}`.
