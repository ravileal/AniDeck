# 84 — Botão de fullscreen no player para todos os layouts

## Objetivo

O player (`/play`) deve oferecer um botão de tela cheia em mobile, desktop e TV, não apenas no
layout mobile, sem devolver o botão de fechar da biblioteca nem quebrar o chrome enxuto do modo TV.

## Contrato

- Botão próprio do host no canto superior direito de `.tv-play`, visível em qualquer viewport,
  quando o player está montado (não aparece na tela de aviso/erro).
- Ação: entra em fullscreen no container `.tv-play` via Fullscreen API (`requestFullscreen`, com
  fallback `webkitRequestFullscreen`); quando já em fullscreen, sai (`exitFullscreen`/fallback).
- Rótulo acessível alterna entre `Tela cheia` e `Sair da tela cheia`; acompanha `fullscreenchange`
  e `webkitfullscreenchange` (inclusive saída por Esc do sistema).
- Alvo de toque >= 44px, foco visível, usa tokens de `theme.css`, respeita safe-area; ícone expandir
  / comprimir.
- Não altera `tv: true` do player nem reintroduz o `#player-close`; `Esc` do remote continua
  saindo da rota.

## Critério de aceite

- Testes: botão presente no player montado; clique chama `requestFullscreen` no container e muda o
  rótulo; segundo clique chama `exitFullscreen`; evento de mudança sincroniza o rótulo; botão
  ausente quando há apenas aviso; `tv: true` preservado.
- `node scripts/gate.sh` → `GATE: PASS`.
