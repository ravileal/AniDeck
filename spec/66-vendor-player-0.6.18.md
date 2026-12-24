# 66 — AniDeck /play atualiza o player vendorizado para 0.6.18

Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Problema (medido em produção)
O host já roda `ghcr.io/ravileal/liveplay:v0.6.18` (health `v0.6.18`, rodando healthy), mas a
tela de play do AniDeck (`http://anideck.ravipc-cachy.local/play`) continua exibindo o estado
antigo "Traduzindo… mostrando a legenda original". Causa: o AniDeck não consome a imagem do
player; ele embute o bundle npm `@ravileal/liveplay-player`, hoje vendorizado em
`vendor/liveplay-player-0.6.11.tgz` (`apps/web/package.json`), então o navegador executa o bundle
antigo mesmo com o player 0.6.18 no ar. O bundle servido por produção
(`/assets/index-CDPMjyrf.js`) contém `mostrando a legenda original` (1 ocorrência); o
`player-ui.js` do liveplay 0.6.18 não contém essa frase e o
`scripts/check-vendored-player.mjs` (passo `vendor:check` do gate) existe exatamente para pegar
essa deriva.

O fix de legenda ao vivo do liveplay 0.6.18 já foi revisado e publicado (commit de release
`aecac958c0627d86c7a8759bad2d2dbd0e79eb8f`); aqui só falta fazer a página executar esse artefato.

## Contrato
1. **Tarball vendorizado 0.6.18**:
   - gerar `vendor/liveplay-player-0.6.18.tgz` a partir do commit de release `aecac95` do liveplay
     (extrair com `git archive` para um diretório temporário fora do repo, ex.:
     `/tmp/opencode/liveplay-pack-0618`, e usar
     `PLAYER_REPO=/tmp/opencode/liveplay-pack-0618 ESBUILD_BIN=/home/ravi/projects/couple-finance/node_modules/.bin/esbuild node scripts/vendor-player.mjs 0.6.18`);
   - o tarball deve conter `package/package.json` com `"version": "0.6.18"` e `package/dist/player-ui.js`
     e `package/dist/player-ui.css` com sha256 idênticos aos de
     `/home/ravi/projects/liveplay/packages/player-ui/dist/` (build reproduzível a partir de
     `aecac95`);
   - remover `vendor/liveplay-player-0.6.11.tgz` no mesmo commit (README do `vendor/`: o nome carrega
     a versão; não deixar o antigo como se fosse o ativo). Não tocar nos tarballs históricos
     0.3.x/0.6.3/0.6.10.
   - não editar à mão `dist/player-ui.js`, `dist/player-ui.css`, `src/` do player nem o checkout
     `/home/ravi/projects/liveplay`.
2. **Dependência e lockfile**:
   - `apps/web/package.json`: `"@ravileal/liveplay-player": "file:../../vendor/liveplay-player-0.6.18.tgz"`;
   - atualizar `pnpm-lock.yaml` pelo install do pnpm (sem edição manual do lock), de modo que
     `pnpm install --frozen-lockfile` passe na worktree; a resolução do pacote no lock deve apontar
     para o tarball 0.6.18 com a nova integridade.
3. **Docs e TODO**:
   - `docs/conformance.md` linha 10: onde diz que a página executa o player `0.6.11` vendorizado,
     atualizar para `0.6.18` (mantendo a prova `vendor:check`);
   - `docs/contracts.md` §Player UI library: atualizar o exemplo do artefato atual para
     `vendor/liveplay-player-0.6.18.tgz` (o texto dizia `0.4.0`);
   - `TODO.md`: adicionar a seção desta task com os passos e as provas medidas, status atualizado
     na mesma ação.
4. **Provas medidas (missão)**:
   - **RED (antes do bump)**: com `PLAYER_REPO=/home/ravi/projects/liveplay`,
     `VENDOR_STRICT=1 pnpm -s vendor:check` falha nomeando `0.6.11` vendorizado vs `0.6.18` do
     checkout; registrar a saída/exit code. (O bundle antigo contém `mostrando a legenda original`;
     o do 0.6.18 não.)
   - **GREEN**: `PLAYER_REPO=/home/ravi/projects/liveplay VENDOR_STRICT=1 pnpm -s vendor:check`
     passa; `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 pnpm -s conformance`
     passa; `pnpm install --frozen-lockfile` passa;
     `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 node scripts/gate.sh` imprime
     `GATE: PASS` (anotar a contagem de passos verdes/skip, incluindo `vendor:check` e
     `conformance`; `player-contract` pode pular se o player do sandbox não responder, `visual` é
     opt-in).
   - **Build web**: rodar `pnpm -s exec nx run web:build` (ou alvo equivalente medido) e provar no
     bundle gerado em `apps/web/dist/assets/*.js` que `mostrando a legenda original` tem 0
     ocorrências e que a versão nova do player está bundlada (ex.: `Traduzindo\u2026`/novo texto
     de indisponibilidade presente, ou hash diferente do bundle antigo). Não commitar `apps/web/dist`.
   - `git diff --check` limpo.

## Owner paths
- `vendor/liveplay-player-0.6.18.tgz` (novo)
- `vendor/liveplay-player-0.6.11.tgz` (removido)
- `apps/web/package.json`
- `pnpm-lock.yaml`
- `docs/conformance.md`
- `docs/contracts.md`
- `spec/66-vendor-player-0.6.18.md`
- `TODO.md`

## Ban-list
- Não alterar código-fonte (`apps/web/src/**`, `apps/api/**`, `packages/**`), testes nem `scripts/**`.
- Não alterar o repositório/checkout `/home/ravi/projects/liveplay` (usar arquivo temporário para o
  pack); não tocar em outras worktrees do AniDeck.
- Não fazer push, merge, deploy, tag, nem acionar pipeline.
- Não usar `git add -A`; commit com caminhos explícitos.

## Critério de aceite
- Worktree `/home/ravi/projects/.worktrees/AniDeck-player-0618` (branch `fix/vendor-player-0618`
  acima de `3f23f05a`) limpa, com um único commit novo contendo apenas os owner paths.
- Tarball novo com versão interna `0.6.18` e hashes de `dist/player-ui.js`/`player-ui.css` iguais
  aos do liveplay `aecac95`; tarball 0.6.11 removido; lockfile coerente.
- RED/GREEN medidos e citados no relatório e na seção de resultado do spec, com contagens e saída
  do gate; bundle web construído sem a frase antiga.
- Relatório cita hash do commit, hashes sha256 do tarball/dist, provas RED/GREEN e `git show --stat`.

## Resultado (medido)

- **RED (antes do bump)**: `PLAYER_REPO=/home/ravi/projects/liveplay VENDOR_STRICT=1 pnpm -s vendor:check`
  → exit 1: `vendor:check FAIL: web vendors the player 0.6.11 but the liveplay checkout is at 0.6.18.`
- **Tarball 0.6.18**: gerado via `git archive aecac95` em `/tmp/opencode/liveplay-pack-0618` e
  `scripts/vendor-player.mjs 0.6.18` com `ESBUILD_BIN` externo; `vendor/liveplay-player-0.6.18.tgz`
  sha256 `9f172caee0341ede21c910b591a6a9e60c74f61594ba3a0f5669480e44221f3f`;
  `package/package.json` interno `"version": "0.6.18"`; `package/dist/player-ui.js` sha256
  `24857c85676e711ef8e3ac6dfa940f73cfa3bb4be5975c1ff2e3973510d4cf3f` e
  `package/dist/player-ui.css` sha256 `406d51c7ef73496d03e3547244c93a2c4939a11d0086212ba4a131ef3814cfc0`,
  idênticos aos de `/home/ravi/projects/liveplay/packages/player-ui/dist/`; 0 ocorrências de
  `mostrando a legenda original` no bundle 0.6.18; `vendor/liveplay-player-0.6.11.tgz` removido.
- **Lockfile**: `pnpm install --frozen-lockfile` exit 0; lock resolve
  `file:vendor/liveplay-player-0.6.18.tgz` versão `0.6.18` com nova integridade.
- **GREEN**: `vendor:check` exit 0 (`player 0.6.18 vendored matches the checkout`);
  `CONFORMANCE_STRICT=1 pnpm -s conformance` exit 0 (`12 provado, 0 entregue-sem-medicao,
  0 pendente`, `CONFORMANCE: PASS`); `CONFORMANCE_STRICT=1 node scripts/gate.sh` exit 0,
  `GATE: PASS`, **8/10 steps green** (lint, format:check, vendor:check, typecheck, quality,
  conformance, contracts, test; player-contract skipped por player down, visual skipped por ser
  opt-in). Testes: domain 102, event-hub 39, indexers 832, api 2289, web 1548 (todos verdes).
- **Build web**: `pnpm -s exec nx run web:build` exit 0; `apps/web/dist/assets/index-BSEkdyKb.js`
  (sha256 `64c376392c63856dd0fec93d273030ca9af7f6719da759e099e656cc276d7138`) com 0 ocorrências de
  `mostrando a legenda original` e 2 ocorrências de `Traduzindo…`; `apps/web/dist` não commitado.
- `git diff --check` limpo; commit único local com os owner paths (sem push/merge/deploy).

## Deploy (medido em produção)
- Merge fast-forward na `main` (`9bf1c2d8bd8ad45afffa677875ca5db55fc706b2`), push `origin/main`; pipeline `anideck` run `1168` `succeeded` com `checkout` do commit `9bf1c2d8`, `gates`, `build` (`anime-tracker-api:local` `sha256:595dcc2eeac55ec2a1abda442bbcf5abaaa65efd9c4a5c54ee189beb0d070f0e`) e `deploy` recreated.
- Container `anime2-anideck`: `running`/`healthy`, imagem `sha256:595dcc2e...` (antes `sha256:f29a523f...`); `/health` 200.
- `/play` em `http://anideck.ravipc-cachy.local/play` agora referencia `/assets/index-BSEkdyKb.js` (sha256 `64c376392c63856dd0fec93d273030ca9af7f6719da759e099e656cc276d7138`), antes `index-CDPMjyrf.js` (sha256 `40171a98...`): 0 ocorrências de `mostrando a legenda original` e 1 de `Tradução automática indisponível`.
