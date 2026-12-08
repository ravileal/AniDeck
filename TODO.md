# TODO

- [done] S1: action contract types (events/result/context/ports/intent shape) + unit tests
- [done] S2: 9 intent factories composed from injected system deps + tests
- [done] S3: facade registry + generator runner/dispatch + tests
- [done] S4: migração para intents/estratégias (monitor, download, cancel, retry via factory+runner; watch/delete com adapters de sistema injetados preservando fluxo/guards existentes; show-reason permanece ação local de UI)
- [done] S5: focused tests, typecheck, `node scripts/gate.sh` PASS (player-contract skipped: player down; visual skipped: VISUAL not set)

## S6 — TV download feedback (concluído)
- [done] S6.1: tag `carregando player N%` no watch-pending com origem downloading/preparing (teste falhando primeiro)
- [done] S6.2: borda do botão de cancelar preenchida com o progresso do download, somada ao anel que gira (teste CSS falhando primeiro)
- [done] S6.3: confirmar X de cancelar com dois cliques (teste de regressão)
- [done] S6.4: gate + commit + rebuild/restart anime2 + validação Playwright
