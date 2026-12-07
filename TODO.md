# TODO

- [done] S1: action contract types (events/result/context/ports/intent shape) + unit tests
- [done] S2: 9 intent factories composed from injected system deps + tests
- [done] S3: facade registry + generator runner/dispatch + tests
- [in progress] S4: wire TV hooks/components to dispatch intents via facade adapters (monitor/download migrated to factory+runner; watch/cancel/delete/undo/show-reason still on existing hook orchestration)
- [done] S5: focused tests, typecheck, `node scripts/gate.sh` PASS (player-contract skipped: player down; visual skipped: VISUAL not set)
