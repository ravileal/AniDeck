# 40 — Contrato de versão/health do AniDeck para a pipeline (F1.4)

Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar. Contexto
normativo: `/home/ravi/projects/specs/media-stack/pipeline-rollout-plan.md`
(revisão 6) e `/home/ravi/projects/specs/media-stack/pipeline-publish-contract.md`
(seção 3.4). Nesta worktree/branch `feat/pipeline-contract` do repo AniDeck:
- `/health` deixa de ser 200 incondicional: payload JSON com `status`, `db`,
  `hub`, `version` refletindo dependências reais (db down/hub down → estado
  unhealthy/não-ok observável; manter contrato compatível para probes atuais e
  ajustar testes/consumidores do repo);
- `APP_VERSION` deixa de ser default fixo silencioso: aceitar/derivar versão de
  build/label/pacote de forma consistente e expor no `/health`/config;
- workflow de release: não publicar `latest`+sha direto sem gate/smoke; alinhar
  com a política comum=local, publish só release/pré-release e promoção
  separada (documentar/se necessário ajustar workflow, sem ativar Actions como
  deploy);
- testes cobrindo antes/durante/depois e negativo de health com db/hub down;
  rodar a suíte relevante e reportar números. Não fazer push/merge/deploy;
  commitar caminhos explícitos na branch. BAN-LIST: `git add -A`,
  `/opt/stacks`, secrets em argv/URL/log, publicar release real.
