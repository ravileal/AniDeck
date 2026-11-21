# T83 — Fechar as 6 reprovações da revisão do card refatorado

Branch: `fix/episode-card-truth-2`. Alvo: `apps/web/src/tv/**`. Plano: `docs/plans/episode-item-refactor.md`.

Revisor independente reprovou o bundle `index-CT_0Hhi4.js` com 6 furos. Ordem de trabalho = ordem abaixo (o primeiro é sistêmico).

## 1. "Não perguntei" não é "o player recusou" (bloqueante)

Medido hoje: **toda** linha com arquivo pinta `Falhou: player_unavailable` no primeiro quadro (160 de 160 linhas em `/tv/series/3`, entre 26 e 75 ms), e se uma leitura falha ou fica presa a linha **fica errada para sempre** (87 linhas presas numa carga) — só recarregar corrige.

Causa: `hasFile` + resposta ausente cai no ramo `failed`, e `answeredFor` marca a temporada como respondida mesmo quando a resposta é `null`, então não há retentativa.

Regra:
- Ausência de resposta **não** é falha. Linha com arquivo e resposta ainda não recebida mostra o estado neutro (play disponível, sem frase de erro).
- Só é falha quando existe resposta **negativa explícita** (com motivo vindo do backend).
- Leitura que falha (erro/rede/bloqueio) mantém a última resposta boa e **volta a tentar** (a temporada não é marcada como respondida com `null`); a retentativa tem que acontecer sem recarregar a página.
- Nenhuma linha pode ficar presa em falha por causa de uma leitura que nunca aconteceu.

## 2. Episódio não exibido sem data

`Em breve` aparece duas vezes no aria e **sem data**; a união `upcoming` não carrega `airDate`. Episódio não exibido deve mostrar `Em breve · 27/11` (ou o formato de data já usado na tela), uma vez, e nunca um verbo que o backend não sustenta.

## 3. Remoção intermitente (2 de 6 quebraram)

Em `/tv/series/10`: numa remoção o anel saiu da linha 375 ms depois de começar e apareceu em **outra** linha, e o `Baixar` devolvido nunca recebeu foco; noutra, a faixa `removido/desfazer` apareceu em **0 de 302** quadros, sem aviso, linha voltando direto para `Baixar`.

Não é para "tentar de novo até passar": instrumente e ache a causa (chave de remoção por episódio × identidade da linha, duas remoções concorrentes, estado perdido em re-render, janela de undo vencendo antes de pintar). A prova é 6 remoções reais com amostragem a 25 ms, **6 de 6** com anel na linha certa do começo ao fim e faixa de desfazer presente.

## 4. Motivo de falha em código interno na TV

O telespectador lê `download_failed` / `player_unavailable`. Toda falha exibida precisa de frase humana em português, com o código só em atributo (`data-*`/log). Mapear os motivos conhecidos e ter um fallback genérico.

## 5. Linha `downloading` com play não diz nada

Duas linhas do mesmo estado leem diferente: quando dá play, a nota `Baixando…` é suprimida. A linha em voo deve sempre dizer que está baixando (e o play, quando oferecido, é adicional).

## 6. Coesão que o plano prometeu

- A tela não decide cópia: `note = row.upcoming ? 'Em breve' : row.note` sai de `TvSeriesPage.tsx` e passa a vir da camada pura (união/card).
- Reduzir o pacote de ~15 campos do `still` a um objeto de exibição coeso.
- `unavailable` para episódio persistido não pode ser ramo morto: ou tem caso real e teste, ou sai da união.
- `TvSeriesPage.tsx` de 1.683 para **≤ 1.200** linhas, sem mover regra para dentro de componente de tela.

## Aceite

- Gate verde (unidade única do systemd), com testes que falham hoje para cada item 1-5.
- Prova viva: carga de página sem nenhuma linha errada em nenhum quadro amostrado; 6 remoções 6/6; 3 trocas de controle; player com 24:29 e faixa brasileira; nenhuma linha exibindo código interno.
- Relatório com: linhas do arquivo antes/depois, testes por suite, quais testes existentes foram substituídos, e o que não deu para provar no sandbox.
