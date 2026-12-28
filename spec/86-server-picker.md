# 86 — Picker de servidor no app (primeiro start)

## Objetivo

No Android e desktop, o app deve permitir escolher o servidor AniDeck no primeiro start (manual ou
descoberto na rede), salvar a escolha e abrir direto nas próximas vezes.

## Contrato

- **Primeiro start (sem servidor salvo):** abrir tela local do client para escolher servidor.
- **Próximos starts:** abrir direto no servidor salvo.
- **Manual:** campo de URL (`http(s)://host[:porta]`) sempre disponível; valida com `GET /health`
  (resposta AniDeck) antes de salvar.
- **Descoberta:**
  - mDNS/DNS-SD: listar serviços AniDeck encontrados na LAN (`_anideck._tcp.local`, fallback HTTP
    local) e confirmar por `/health`.
  - Probe ativo (“Buscar”): testar hosts `.local`/candidatos conhecidos nas portas conhecidas
    (`80`, `8481`, `8482`) via `GET /health` com timeout curto; só listar os que respondem como AniDeck.
- **Persistência:** desktop reaproveita `~/.config/anideck/desktop.json`; Android usa config em app-data.
- **Trocar servidor:** ação local para limpar seleção e voltar ao picker.

## Fora de escopo

- Múltiplos perfis/autenticação.
- Varredura completa de subnet.
- Mudanças no web remoto.
