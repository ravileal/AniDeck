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
