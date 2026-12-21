# 44 — Docs/regras locais do AniDeck para deploy pela pipeline (F3.2/F3.1)

Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar. Contexto:
plano `~/projects/specs/media-stack/pipeline-rollout-plan.md` rev.6; o ban
global de deploy está centralizado em `/home/ravi/AGENTS.md`. Nesta
worktree/branch `feat/pipeline-docs-rules` do AniDeck:
- retire de `AGENTS.md`, `docs/runbook.md` e README/docs os incentivos a
  `docker compose up`/build manual como caminho normal de deploy; aponte para o
  ban central e para a pipeline do hub (mantendo comandos manuais de dev/teste
  claramente marcados como dev-only quando necessários);
- inclua referência curta local (em `AGENTS.md`/docs do repo) de que deploy
  deste ecossistema é pela pipeline do hub, exceções explícitas (self-deploy
  hub via `hub-deploy.sh`, autorização do operador), sem duplicar o texto do
  ban global;
- verifique que nenhum doc diz que Actions faz publish/deploy como caminho
  atual (workflows já são referência desligada); rode validações possíveis
  (grep/scripts/testes relevantes) e commite caminhos explícitos na branch;
  sem push/merge/deploy.
BAN-LIST: `git add -A`, `/opt/stacks`, segredos, mudar runtime/testes de
negócio fora de docs, publicar release.
