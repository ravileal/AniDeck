# Spec 38 — OSD do player precisa sumir após alguns segundos

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. TDD. Sem push, merge, deploy.

## Contrato

O operador relata que o player parou de esconder a HUD/OSD depois de alguns segundos sem interação. Causa localizada: `apps/web/src/player/useTvRing.ts:83-86` mantém um `setInterval` de 3 s que dispara `pointermove` no `.pl-stage` enquanto o foco está dentro do host. A biblioteca usa esse evento como “viewer is here” e reseta o `scheduleIdle` (5 s), então o OSD nunca esconde.

Corrigir para que o OSD volte a esconder após o idle normal da biblioteca quando não há interação real. O `wake()` deve continuar apenas em atividade do usuário/foco/tecla, nunca em timer periódico.

## Owner paths (escrita permitida)

- `apps/web/src/player/useTvRing.ts`
- Teste novo/existente: `apps/web/src/player/useTvRing.test.tsx` (ou `useTvRing.test.ts`)

## Ban-list

- Não editar a biblioteca do player, `tvRing.ts` (política de foco), CSS, backend, hub, infra.
- Não remover o foco de abertura nem o `beforeKey`; não mexer em seek/row policy.
- Não usar skip para esconder o caso; sem commit/push/merge.

## Critério de aceite (TDD)

1. **RED:** teste com fake timers e um host fake que conta eventos `pointermove`: após o mount e o wake inicial, avançar 10 s sem foco/tecla não pode emitir nenhum `pointermove` novo. Contra o código original falha com emissões em 3 s/6 s/9 s.
2. `wake()` continua acontecendo em `focusin` real e em tecla consumida pela policy (atividade do usuário).
3. O foco de abertura continua sendo aplicado quando o botão `#pl-play` está pintado; a policy de `tvRingAction` continua intacta.
4. Nenhum timer periódico permanece no unmount; cleanup limpa listeners/observer.
5. Suíte web completa e `node scripts/gate.sh` com `GATE: PASS`, números reais.
6. `git diff --stat`/`git status --short` com só arquivos autorizados; nenhum commit.

## Formato de saída

Curto: RED com trecho, GREEN, suíte/gate com números, diff stat.
