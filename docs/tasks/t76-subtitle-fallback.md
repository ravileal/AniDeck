# T76 — Enquanto a tradução não fica pronta, a legenda original aparece

Branch: `fix/subtitle-fallback`. Alvo: `packages/player-ui/src/subs.js` (e o player em `torrent-play-poc`), mais o que o tracker precisar para o aviso.

Medido pelo revisor na TV viva (episódio cujo arquivo só tem inglês, S01E09):

- `video.textTracks` = `[{Inglês, eng}, {Português (auto), pt-BR}]`, com o `Português (auto)` já selecionado no menu.
- Nos primeiros ~10 minutos o documento da faixa traduzida respondeu **503 `subtitle not ready`** e a tela ficou **sem legenda nenhuma** — não caiu para o inglês sozinha.
- Quando o passe terminou, o português apareceu ("Você encontrou para nós! Obrigado.").
- Os 351 segmentos `*.pt.vtt` já estavam traduzidos no HLS, então o documento inteiro é o gargalo, não a tradução.

O usuário descreveu exatamente isso: *"ao clicar pra assistir um EP… agora ele não tem legenda traduzida. Na verdade nem mostra legenda em inglês."*

## Regra

1. Se a faixa traduzida ainda não estiver pronta, a legenda **não pode ficar vazia**: cai para a faixa original (inglês) automaticamente, com um aviso discreto ("traduzindo… mostrando o original").
2. Quando a tradução ficar pronta, troca para o português no ponto em que o vídeo está — sem perder a posição nem reabrir o player.
3. Nada de tela sem cue por minutos: o estado visível é sempre "original", "traduzido" ou o aviso de que está traduzindo.
4. Preferir o documento por segmento (`<seg>.pt.vtt`) quando o documento completo não estiver pronto, se isso for mais barato que esperar — os segmentos já estão traduzidos.

## Aceite medido

- No player, com um arquivo sem PT: nas primeiras amostras há cue em inglês na tela (texto real colado) e o aviso de tradução; quando o passe termina, a cue passa a português sem intervenção (colar texto antes/depois e o instante da troca).
- Com arquivo que já tem PT: comportamento atual preservado (PT direto, sem aviso).
- Nenhuma amostra de 500 ms com a tela sem cue enquanto houver faixa original disponível.
