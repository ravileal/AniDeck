# T84 — Fechar as duas contradições que sobraram

Branch: `fix/episode-badge-truth`. Alvo: `apps/web/src/tv/episode/**` (camada pura) + teste de tela.

A re-revisão do bundle `index-DCd8-0lU.js` aprovou os seis furos, mas registrou duas contradições visíveis que não são regressão — e são exatamente a classe "status errado" que o usuário reclamou.

## 1. Selo de sucesso sobre uma frase de arquivo sumido

Medido: 133 linhas mostram o selo **"pronto para assistir"** (tom de sucesso, derivado de `hasFile` da API) logo acima de **"O arquivo deste episódio não está mais no disco."**

Regra: o selo é parte do estado resolvido, não do `hasFile` cru. Se a resposta do player é negativa para aquele arquivo (`file_missing` e afins), a linha **não** pode exibir selo de sucesso — o selo passa a descrever o que a linha realmente oferece. Quando a resposta é positiva, o selo de sucesso volta.

Cuidado: o caso "arquivo no disco, resposta ainda não chegou" (`unanswered`) continua mostrando o selo neutro/de sucesso de antes — não é falha.

## 2. Retentativa que desiste com a linha na tela

Medido: as retentativas param depois de 8 rodadas (~82 s). Um bloqueio mais longo deixa as linhas em estado neutro até uma mutação ou navegação.

Regra: enquanto a linha está visível, a leitura continua sendo tentada (intervalo pode crescer até um teto, ex. 30 s, sem parar). A retentativa só pode parar se a linha saiu da tela.

## Aceite

- Testes que falham hoje para os dois casos (selo derivado do estado resolvido; retentativa além da 8ª rodada com a tela aberta).
- Gate verde (unidade única do systemd).
- Prova viva: série com arquivos que o player nega (`/tv/series/3`, o caso Inuyasha) — **zero** linhas com selo de sucesso e frase de arquivo sumido; e um bloqueio de `/playback` por mais tempo que o antigo teto (~100 s) terminando com as linhas se corrigindo sozinhas, sem recarregar.
- Relatório: testes por suite, linhas do arquivo antes/depois, e o que não deu para provar.
