# Testes de UI: o que cada camada mede

Regra do projeto, não sugestão. Um comportamento só entra na tabela de `docs/conformance.md` com a
camada certa de teste **e** medição — e o card de episódio é o caso onde as camadas se confundem com
facilidade, porque o mesmo pixel muda por quatro motivos diferentes (`state`, `phase`, amostra do
cliente e arquivo em disco).

## As quatro camadas

| camada | o que mede | o que **não** mede | onde vive |
|---|---|---|---|
| componente | DOM de **props fixas**: texto exato, `aria-label`, elemento presente/ausente, variável CSS preenchida | de onde veio o dado; geometria; animação correndo | `apps/web/src/**/*.test.tsx` |
| matriz | **cada estado isolado** × o que deve e o que não deve existir | a passagem de um estado para outro | `apps/web/src/pages/queue-screen/episodeRowMatrix.test.tsx` |
| transição | **antes, durante e depois** de uma ação do usuário | o backend real | specs ao lado da tela que muda |
| produção | a página real, com dado real, lida por seletor | nada que não esteja na tela | medição manual, registrada em `docs/conformance.md` |

Componente e matriz são baratos e pegam regressão de rótulo. Eles **não** provam transição: cada
estado pode estar certo e a passagem entre eles errada. Foi assim que `state=published` +
`phase=downloading` mostrou "Fila de download" sem anel com a matriz inteira verde.

## Regra da transição

Toda aresta do card tem de ser testada nas três fases, e cada fase afirma também **o que não pode
existir**:

1. **antes** — estado X renderizado, DOM inicial conferido.
2. **durante** — ação disparada com `fetch` pendente e fake timers: o que aparece no meio do caminho (botão
   bloqueado, verbo saindo, anel ainda ausente, toast recém-exibido).
3. **depois** — resposta resolvida: o que entra, o que sai e o que **nunca** pode ter aparecido em
   nenhuma das fases.

Sem a fase "durante" o teste vira duas fotos e não protege a transição. Aresta obrigatória hoje:

| de | para | durante não pode | depois tem de |
|---|---|---|---|
| esperando (tag + verbos de fila) | baixando | anel antes da amostra chegar | tag sai, anel com `N%` |
| baixando (anel) | arquivo na biblioteca | anel sumir antes de o arquivo existir | anel e % somem, play entra |
| baixando | falhou | percentual inventado | play vira info, download vira tentar |
| falhou | fila ou baixando | "Tentar novamente" aceitar clique duplo | modal fecha, "Falhou" sai |
| importado | sem arquivo | palavra "desfazer" em qualquer fase | "Pronto para baixar", play sai |
| sem arquivo | preparando → tocando | legenda de texto no preparo | anel do preparo sai |

## Regra do bug

Bug só conta como corrigido com **par vermelho/verde**: o teste novo falha no código antigo (mostre a
mensagem) e passa no novo. Se a expectativa precisou mudar para o teste passar, o bug não foi
corrigido — a expectativa é a definição do comportamento, não o retrato do código atual.

## Regra do estado novo

Ao introduzir estado, `phase` ou verbo novo:

1. uma linha nomeada na **matriz** (estado novo aparece como buraco, não como verde);
2. cada aresta que chega ou sai dele na **transição**;
3. a linha correspondente em `docs/conformance.md` com o caminho do teste — o medidor
   (`scripts/check-conformance.mjs`) falha se o caminho sumir.

## Convenções

- Nome do teste diz o comportamento, não o arquivo: `keeps the ring until the file lands`, não
  `renders state downloading`.
- Asserção por **texto visível e `aria-label`**, nunca por classe interna — classe é detalhe de CSS,
  rótulo é contrato com o usuário.
- O que a tela **não** pode mostrar se afirma com `queryBy*` nulo e, quando o texto é proibido,
  varrendo o `textContent` do card inteiro (foi assim que "desfazer" foi provado ausente).
