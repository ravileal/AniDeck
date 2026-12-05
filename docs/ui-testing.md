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
| baixando | falhou | percentual inventado, ou `Falhou` antes da releitura da temporada | play vira info, download vira tentar |
| falhou | fila ou baixando | "Tentar novamente" aceitar clique duplo | modal fecha, "Falhou" sai |
| importado | sem arquivo | palavra "desfazer" em qualquer fase | "Pronto para baixar", play sai |
| sem arquivo | preparando → tocando | legenda de texto no preparo | anel do preparo sai |

## Regra das legendas de apoio

Enquanto a aresta está no meio — escrita em voo ou releitura da temporada — o card mostra **só o
essencial**: o verbo, o anel ou o giro. A coluna de status fica vazia: nenhuma palavra de badge
("Fila de download", "Baixando", "Baixado", "Falhou"), nenhuma frase de espera
("aguardando…") e nenhuma contagem ("Faltam 9 min", "2 de 3", "Retentativas"). A fase
"depois" devolve a legenda que o estado final prevê. A prova lê o `[data-episode-status]` vazio na
fase "durante" e o texto de volta na fase "depois" em `SeriesPage.transitions.test.tsx`.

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

## Regra do comportamento extinto

Quando o dono remove um comportamento por decisão de produto, a spec que media esse comportamento
**sai junto no mesmo commit** e o motivo fica escrito (aqui ou na entrada de changelog): "spec X
removida porque Y deixou de existir por pedido do dono em Z". Spec vermelha medindo coisa extinta
não fica no repo. Duas saídas erradas: manter o vermelho "como lembrete" e afrouxar a asserção até
passar. Se o comportamento só existia como parte de um caso maior, o caso perde o trecho e mantém o
que ainda mede — o título encolhe junto, para não prometer o que não afirma.

## Convenções

- Nome do teste diz o comportamento, não o arquivo: `keeps the ring until the file lands`, não
  `renders state downloading`.
- Asserção por **texto visível e `aria-label`**, nunca por classe interna — classe é detalhe de CSS,
  rótulo é contrato com o usuário.
- O que a tela **não** pode mostrar se afirma com `queryBy*` nulo e, quando o texto é proibido,
  varrendo o `textContent` do card inteiro (foi assim que "desfazer" foi provado ausente).

## Cobertura de tipos: o buraco é uma linha vazia

Toda linha de episódio é medida por treze tipos de caso, um arquivo por tipo. A tabela abaixo é a
enumeração: tipo novo entra aqui **antes** do teste, e o medidor (`scripts/check-conformance.mjs`)
falha quando um tipo some, quando o arquivo citado não existe, ou quando o arquivo não tem teste
nenhum. Um tipo pedido sem arquivo aparece como buraco nomeado — nunca como verde.

| tipo | o que mede | arquivo que cobre |
| ---: | --- | --- |
| 1 | variantes com limítrofes: percentual 0/1/99/100/100,4/negativo/>100/`null`/`undefined`/`NaN`, fase desconhecida, estado inesperado | `apps/web/src/pages/queue-screen/rowVariants.test.tsx` |
| 2 | ausência: o que cada variante não pode mostrar (tag só na espera, legenda só com número, play ausente, sem info fora de falha) | `apps/web/src/pages/queue-screen/rowAbsence.test.tsx` |
| 3 | interação: um clique, um handler, o payload certo (episódio, hash, ação); bloqueado não chama | `apps/web/src/pages/queue-screen/rowInteraction.test.tsx` |
| 4 | proteção contra repetição: duplo clique/duplo submit, in-flight recusa o segundo clique | `apps/web/src/pages/queue-screen/rowRepetition.test.tsx` |
| 5 | estado interno de UI: picker e modal de falha abrem/fecham, foco volta ao botão de origem | `apps/web/src/pages/queue-screen/rowModalCycle.test.tsx` |
| 6 | ciclo assíncrono: carregando, sucesso, vazio, erro, nova tentativa, resposta fora de ordem | `apps/web/src/pages/queue-screen/rowAsyncCycle.test.tsx` |
| 7 | dados degradados: campo `null`, fase ausente, estado inesperado, hub sem amostra | `apps/web/src/pages/queue-screen/rowDegradedData.test.tsx` |
| 8 | acessibilidade: papel/nome, `disabled` × `aria-disabled`, foco inicial, `aria-live`, ordem de tab, nomes distintos entre banner e linha | `apps/web/src/pages/queue-screen/rowA11y.test.tsx` |
| 9 | estilo observável: classe condicional, variável CSS exata, `prefers-reduced-motion` | `apps/web/src/pages/queue-screen/rowStyle.test.tsx` |
| 10 | fronteira de erro: linha que lança não derruba a lista, fallback aparece, vizinhas continuam | `apps/web/src/pages/queue-screen/rowErrorBoundary.test.tsx` |
| 11 | contrato DTO → visual: fixture gravada da api pelo mapeamento real (`episodeRowView`) | `apps/web/src/pages/queue-screen/rowDtoContract.test.tsx` |
| 12 | conteúdo e formato PT-BR: `12%` sem espaço, vírgula decimal, plural, nenhum termo técnico | `apps/web/src/pages/queue-screen/rowFormat.test.tsx` |
| 13 | determinismo: N renderizações com timer real, resultado não oscila | `apps/web/src/pages/queue-screen/rowDeterminism.test.tsx` |

O buraco também vale para a linha da **fila**: `RowBoundary` (tipo 10) embrulha cada card de
`QueueList`, e o nome acessível do `×` do banner de troca ("Fechar aviso") não pode voltar a colidir
com o "Dispensar <episódio>" da linha.
