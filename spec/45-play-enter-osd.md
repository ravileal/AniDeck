# Spec 45 — Enter do play: OSD some após 5 s (falha pré-existente nomeada)

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. Debugging sistemático primeiro. Sem push, merge, deploy.

## Contrato

O teste `/tv/play alterna a reprodução com Enter no controle do meio` (`tests/tv-nav/play/tv-play-nav.spec.ts:82`) falha isolado: depois do Enter que dá play, ele espera 5,2 s e exige `osdVisible === true` e foco em `pl-play`. O comentário do teste (`:112-113`) assume que a rota reseta o deadline de idle enquanto o ring está num stop — esse keep-alive foi removido de propósito (`a66e166`, a pedido do operador: a HUD deve sumir após alguns segundos sem interação).

Decidir com evidência qual é o comportamento correto hoje e deixar o teste verde **sem enfraquecer a prova**:

- Enter em `pl-play` alterna play/pause (aria-label `Reproduzir`/`Pausar`, `paused`, `currentTime` avança, duração do clip).
- Após ~5 s sem interação, o OSD está oculto (`is-idle`/invisível) — comportamento desejado pós-`a66e166`.
- Uma tecla/interação seguinte reacorda o OSD (e o Enter seguinte volta a pausar), se a biblioteca/host suportarem.

## Owner paths (escrita permitida)

- `tests/tv-nav/play/tv-play-nav.spec.ts`
- `tests/tv-nav/play/screen.ts` somente se o helper `osdVisible` precisar de outra leitura (visibilidade real vs classe)
- `apps/web/src/player/useTvRing.ts` / `usePlayerKeys.ts` **somente se** a medição provar bug de produto (Enter/wake quebrado)

## Ban-list

- Não reintroduzir keep-alive periódico do OSD (a correção `a66e166` é requisito do operador).
- Não deletar as asserções de toggle/tempo/duração; não trocar o teste por smoke vazio.
- Não tocar em grafos/baselines, produção fora de player keys/ring, hub/infra.
- Sem commit, push ou merge.

## Critério de aceite

1. Reprodução isolada antes da mudança: comando exato (`pnpm tv-nav --grep "alterna a reprodução"` ou arquivo) com a falha nomeada (qual expect quebra).
2. Causa medida: estado real do OSD/foco/paused em t=0, +5,2 s e após a tecla seguinte — com trechos de DOM/estado do harness, não suposição.
3. Correção mínima no lado culpado (teste ou produto); se for teste, manter asserções de toggle (paused/label/tempo/duração) e trocar só a expectativa de visibilidade em +5,2 s pelo comportamento projetado, com comentário atualizado.
4. Prova: o teste isolado passa **3× seguidas**; `pnpm tv-nav --grep "tv-play"` (arquivo do play) verde; `node scripts/gate.sh` PASS.
5. `git diff --stat`/`git status --short` só nos owner paths; nenhum grafo alterado.

## Formato de saída

Curto: causa (produto vs teste) com medição, mudança por arquivo:linha, 3× verde isolado, arquivo do play, gate, diff stat.
