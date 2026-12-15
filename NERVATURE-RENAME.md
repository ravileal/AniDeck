# Aviso: event-hub foi renomeado para Nervature

O hub que consome os eventos do anime-tracker agora se chama **Nervature** (repo `ravileal/nervature`).

O mapeamento GitHub do repo continua `ravileal/anime-tracker` → namespace `anime-tracker` e o arquivo `.event-hub.json` não muda. Atualize menções a `event-hub` em docs/skills para `nervature`. Os endpoints `/events`, `/ingest` e `/config/sync/github` seguem idênticos, assim como os headers `X-Event-Hub-*`.
