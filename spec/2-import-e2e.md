Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de comecar.

# Frente 2 — import de pack ja completo + E2E do fluxo completo de pack

- Run: `anideck-pack-fluxo`; executor: `executor-2-anideck-pack-fluxo`; manager: `manager-anideck-pack-fluxo`; decisao final: `operator-anideck-pack-fluxo`.
- Repo confirmado: `/home/ravi/projects/AniDeck` (anime2 e a stack/ambiente de producao, nao um repo separado).
- Worktree: `/home/ravi/projects/.worktrees/AniDeck-e2`; branch: `fix/pack-import-already-complete`; base: `develop` em `d92c41a`.
- Plano/status por item: `TODO.md`, secao "PK2 — frente 2 (import de pack ja completo + E2E)".

## Objetivo

Corrigir no anime2 (codigo AniDeck) a falha de import em torrent de pack ja completo e entregar o E2E do fluxo completo de pack.

## Diagnostico exigido (antes do fix)

- Causa raiz citada com `arquivo:linha`: caminho de import do pack quando o torrent ja esta completo antes do import, e onde esse estado gera erro, travamento ou nao-processamento.
- Investigar o fluxo real: grab/selecao -> queue item -> torrent no Transmission -> evento/conclusao -> importacao dos arquivos do pack -> vinculacao episodio/arquivo -> estado final.

## Correcao observavel

- Torrent de pack ja completo importa com sucesso sem intervencao manual.
- Episodios e arquivos ficam vinculados corretamente, sem duplicar e sem erro espurio.
- Comportamento idempotente se reprocessado.

## Testes exigidos

1. Regressao que falha antes e passa depois do fix para torrent ja completo, commitada junto com o fix.
2. Teste de jornada do import com antes/durante/depois e assercao positiva e negativa em cada ponto.
3. E2E do fluxo completo de pack cobrindo grab/selecao, wanted, download, import concluido e estado final consistente, com antes/durante/depois por transicao. Rodar ate onde a frente permite e reportar com numero medido; o passe final completo depende da integracao da frente 1 pelo manager — nomear qualquer bloqueio nesse ponto em vez de esconder.

## Limites (ban-list desta frente)

- NAO corrigir wanted nem orfaos pos-delecao (frente do `executor-1-anideck-pack-fluxo`); se o E2E esbarrar neles, reportar evidencia ao manager.
- Nao editar arquivos de outro agente do run; um escritor por worktree.
- Sem push, merge ou deploy sem ok explicito do operator. Commit local convencional so com caminhos explicitos (`git add <paths>`, nunca `git add -A`).

## Entrega ao manager

Causa raiz, arquivos tocados, worktree/branch/commit, comandos executados e numeros medidos, bloqueios. Marco resumido em 1-2 linhas em `/home/ravi/.local/state/nrv-orch/runs/anideck-pack-fluxo/status.md` e anunciado no canal `anideck-pack-fluxo` para `manager-anideck-pack-fluxo`. Se ambiguo, perguntar ao manager antes de escrever codigo.

## Atualizacao de escopo (manager, msg 22) — E2E jornada completa projetado

Evidencia do operator (msg 18, mesmo item `974f54de`): o E2E desta frente passa a cobrir a jornada completa — grab de episodio unico de pack, wanted so dele, download, import, playback no arquivo certo e delete sem orfaos. Pernas de wanted recomputado dos ativos do hash e de delete (progresso, thumbs e rows) sao da frente 1 em paralelo: sao dependencias nomeadas abaixo, nao sao corrigidas aqui. Import assincrono e recovery existente preservados; ausencia definitiva segue terminando pelo watchdog/timeout existente (vereditos ruins seguem strikes/swap/fail em `torrent-watchdog.service.ts:222-243`, intocados) — o defer transient so dispara no sinal de conclusao sobre torrent `complete`, nunca substitui o caminho de saude ruim.

| Perna | Transicao (antes/durante/depois) | Dono | Estado medido |
| --- | --- | --- | --- |
| L1 grab ep. unico do pack | antes: sem row; durante: row `published` ep. [n]; depois: `download.queued` entregue | api existente | sandbox E2E PASS (fixture single 202) |
| L2 wanted so dele | antes: wanted do subconjunto anterior; durante: recomputa dos ativos do hash; depois: wanted = so o pedido da row viva | **frente 1** | bloqueado — dependencia nomeada, nao corrigir aqui |
| L3 download/selecao | antes: torrent presente/percentDone stale; durante: executor aplica files-wanted do pedido; depois: arquivo do pedido 100% | executor media-stack (`transmission-add`) | nao re-rodado nesta frente (repo externo); janela stale provada viva em PK2.2 |
| L4 import ja completo | antes: sinal prematuro sem o arquivo; durante: defer `downloading` sem blocklist; depois: arquivo cai -> `imported` idempotente | **esta frente** | done: jornada `importer.pack-complete.spec.ts` 3/3 (antes/durante/depois pos/neg) + sandbox import PASS |
| L5 playback arquivo certo | antes: sem file row; durante: resolver vivo no indice nomeado; depois: file row do episodio pedido | existente (S70) | pin medido: pack944 queue-route 2 passed (indice 0, nao o maior 59); step E2E com fixture pack pendente de L2/L3 |
| L6 delete sem orfaos | antes: file row presente; durante: delete/limpeza; depois: zero rows/thumbs orfas do episodio | **frente 1** | bloqueado — dependencia nomeada, nao corrigir aqui |

Bloqueio restante para o passe final completo: L2+L6 (frente 1) e re-rodada de L3/L5 com fixture pack real apos integracao pelo manager.

### Passos executaveis da jornada (para o passe final pos-integracao)

Setup: sandbox do ar (`scripts/sandbox-up.sh`), release de pack multi-arquivo semeada com o
torrent ja completo no cliente (mesmo hash de grabs anteriores, wanted so do subconjunto
antigo) — espelha o item vivo 974f54de. Cada perna mede ANTES/DURANTE/DEPOIS com assercao
positiva (o que existe) e negativa (o que nao pode existir).

1. **L1 grab:** `POST /api/v1/queue {releaseId, episodes:[1]}` (ou `POST /watch` S1E1).
   Positiva: row `published` com `episodes:[1]`, evento `download.queued` no hub.
   Negativa: nenhuma segunda row do mesmo episodio.
2. **L2 wanted (frente 1):** ler o torrent no Transmission apos o `transmission-add`.
   Positiva: `files-wanted` = exatamente o arquivo do ep. 1 (uniao dos ativos vivos do hash).
   Negativa: nenhum arquivo fora dos pedidos das rows vivas do hash continua wanted.
3. **L3 download:** aguardar o arquivo do ep. 1 nos bytes (percentDone do wanted = 100%).
   Positiva: arquivo presente no diretorio do pack. Negativa: nenhum outro episodio novo baixado.
4. **L4 import ja completo:** disparar/aguardar a conclusao (hook ou recovery/watchdog).
   Positiva: row `imported`, exatamente um `episode_files` novo (ep. 1), biblioteca com o
   arquivo do ep. 1. Negativa: zero rows novas dos irmaos do pack, zero `blocklist` do hash,
   zero transicao `failed`. Re-disparar a conclusao: `already_imported`, contagens inalteradas.
   (Ja rodado como jornada unitaria com FS real: `importer.pack-complete.spec.ts`, 4/4.)
5. **L5 playback:** resolver o ep. 1 (`GET /api/v1/player/...` ou a fila do episodio).
   Positiva: indice/arquivo do ep. 1 nomeado (nunca o maior do pack).
   Negativa: ep. inexistente nao resolve por chute (`null`/recusa), irmao resolve no seu indice.
   (Ja rodado: perna na jornada acima + pins pack944 do `player.service.spec.ts`.)
6. **L6 delete (frente 1):** deletar o arquivo do ep. 1 pela tela de serie.
   Positiva: ep. 1 volta a "pronto para baixar". Negativa: zero `episode_files`, progresso,
   thumbs e rows orfas apontando para o arquivo apagado; irmaos importados intactos.
