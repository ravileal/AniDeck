Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de comecar.

# 61 — Fake Transmission / torrent server (test double)

## Contrato

1. Implementar o plano `docs/superpowers/plans/2026-12-22-fake-transmission-server.md`, que é a fonte detalhada de tarefas, interfaces, presets, cenários e comandos. Este spec fixa o contrato de escopo, owners, ban-list e aceite.
2. O double é um servidor HTTP fake do RPC do Transmission em `tests/fake-transmission/`, Node ESM sem dependências novas, com estado em memória, relógio virtual, injeção de falhas e API de controle `/__control/*`. Ele não move bytes nem substitui o Transmission/tracker reais do E2E.
3. Cobertura obrigatória: preservar toda a suíte existente (rodando intocada no gate) e adicionar a matriz de cenários definida no plano, incluindo os casos de pack faltando/duplicado (formato DBZ), metadata atrasada/ausente, add duplicado/erro, hash divergente, remoção recusada, mesmo hash em dois indexers, saudável vs. morto/travado, completo/parcial, compartilhamento/cancelamento/retry e isolamento de outros torrents/séries/episódios.
4. Testes em três camadas: contrato do fake em `scripts/fake-transmission-*.test.mjs` (coletado pelo passo `contracts` do gate), integração HTTP real da API em `apps/api/test/queue/fake-transmission.*.spec.ts`, e smoke opt-in do executor real em `tests/fake-transmission/executor-smoke.sh` (fora do gate).
5. Onde o comportamento de produto ainda é baseline conhecido (pack faltando continua `published`, executor sai 3), o teste deve ser rotulado `characterization` e não pode ser apresentado como correção. Não implementar o fallback de cobertura nesta frente.
6. Entregar documentação em `tests/fake-transmission/README.md`, `docs/queue-e2e.md`, `README.md` e `docs/quality-gates.md`, além de `TODO.md` com status e medições reais.

## Owner paths

- `tests/fake-transmission/**`
- `scripts/fake-transmission-*.test.mjs`
- `apps/api/test/queue/fake-transmission*`
- `TODO.md`, `spec/61-fake-transmission-server.md`, `docs/superpowers/plans/2026-12-22-fake-transmission-server.md`
- `tests/fake-transmission/executor-smoke.sh`
- `docs/queue-e2e.md`, `README.md`, `docs/quality-gates.md`
- `quality-baseline.json` somente se `pnpm -s quality` exigir e com justificativa restrita aos arquivos medidos tocados

## Ban-list

- Não importar o fake em `apps/*/src`, `packages/*/src` ou qualquer código de produção.
- Não alterar compose, infraestrutura de stack, Dockerfile, deploy, pipeline ou imagem publicada.
- Não mudar seleção/score/parser/watchdog/executor/contrato de eventos; não relaxar testes existentes nem apagar cobertura.
- Não usar rede externa, segredos reais, sleeps longos, escrita no repo ou portas fixas nos testes do gate.
- Não fazer push, merge, deploy ou commit em `main`; commits locais com caminhos explícitos.
- Não declarar smoke de executor como PASS sem execução real; se indisponível, registrar a limitação.

## Critérios de aceite

- [ ] Testes de contrato do modelo de cenário e do servidor fake cobrem todos os presets e métodos/edge cases; verdes em `node --test scripts/fake-transmission-*.test.mjs`.
- [ ] API real via HTTP (`createQueueTestApp` + `TRANSMISSION_URL`) cobre `TransmissionClient`, metadata vazia/atrasada, `GET/POST /queue/:id/files`, handshake 409/rotação/auth, timeout/erro de protocolo e remoção seletiva.
- [ ] Matriz de segurança cobre leitura das configurações diversas, torrent compartilhado entre episódios/temporadas, cancelamento/swap sem tocar vizinho, remoção externa/reconcile, retry/re-add, completo/parcial, mesmo hash em dois indexers e busca/download de outro episódio continuando a publicar `download.queued`.
- [ ] Smoke opt-in do executor real exercita `transmission-add.sh` e `torrent-health.sh` contra o fake, com asserções de estado positivo/negativo, cleanup e sem entrar no gate; resultado real registrado no TODO.
- [ ] Documentação explica o que o fake é e o que não é, comandos reproduzíveis, schema de cenário, presets e matriz.
- [ ] `node scripts/gate.sh` imprime `GATE: PASS`; `git diff --check` limpo; `TODO.md` com números reais e status `done`; commits locais em caminhos explícitos.
- [ ] Nenhum código de produção, compose/deploy ou teste existente foi alterado para acomodar o fake.

Harness usado pelo spec 62 (pack coverage fallback).
