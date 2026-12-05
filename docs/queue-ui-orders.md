# Fila de pedidos (UI do card)

Pedidos recebidos e ainda **não** executados. Cada item só sai daqui quando tem: código, teste
executável na camada certa (`docs/ui-testing.md`) e medição na página real.

## 1. Card não pode ficar com marca de "removido" depois de excluir o EP

Hoje, ao excluir um episódio, a linha passa por um estado visual de saída (`data-removal`,
`removal-row-leave`) e em alguns caminhos resta um resíduo de "removido" (tag/botão). O pedido: ao
concluir a exclusão, **nenhuma marca de removido permanece** no card — o card termina em
"Pronto para baixar" com o verbo de baixar, e nada de "removido"/"desfazer"/"Restaurar".

Aceite: depois da exclusão, uma varredura do texto do card não encontra a palavra "removido" nem
"desfazer"; os únicos verbos são os do estado final; a animação de saída pode acontecer, mas não
deixa classe nem atributo pendurado (`data-removal` ausente ao final).

Onde olhar: `apps/web/src/pages/series-screen/useFileRemoval.ts`, `components/undo.tsx`,
`pages/series-screen/episodeColumnsTable.tsx`, `apps/web/src/tv/series-screen/useSeriesRemoval.ts`.

## 2. Sem legendas de "suporte" durante transição de estado

Enquanto o card está no meio de uma transição (escrita em voo, releitura da temporada, amostra do
cliente chegando), as legendas auxiliares do card — texto de apoio ao lado do botão, dica de fila,
frase de "aguardando", contagem — **não devem aparecer**. A transição mostra só o essencial: o verbo
ou o anel/giro, sem texto de apoio competindo.

Aceite: em cada aresta de `docs/ui-testing.md`, a fase "durante" afirma a **ausência** dessas
legendas (`queryByText` nulo para cada uma que hoje aparece), e a fase "depois" volta a mostrá-las se
o estado final as tiver por definição.

Onde olhar: `apps/web/src/pages/queue-screen/EpisodeLeadSlot.tsx`, `EpisodeStatusContent.tsx`,
`pages/series-screen/episodeRowView.ts`.

## 3. Modal de informação do erro sem "Tentar novamente"

O modal aberto pelo botão de **info** existe para **explicar** por que o download falhou. O pedido:
tirar dele o botão "Tentar novamente" — a tentativa continua sendo o verbo da própria linha
("Tentar novamente" no card), e o modal só fecha.

Aceite: o modal mostra o motivo (vindo da API), tem apenas o fechar (`✕` e/ou "Fechar"), foco
inicial no fechar, e **nenhum** "Tentar novamente" dentro dele; acionar o retry na linha continua
funcionando. Isso **inverte** o item 11 de `docs/conformance.md` (que hoje cita o retry dentro do
modal) — a tabela tem de ser atualizada junto, com a nova medição.

## 4. O anel de download precisa ter movimento enquanto baixa

O arco `conic-gradient` do botão de download é **medidor**: ele mostra o percentual e não se mexe.
Com torrent lento (~0,1%/15 s) a linha fica visualmente parada e parece travada. Pedido: um ponto de
acento orbitando a trilha **enquanto o item está movendo**, parado quando estagna, e `animation: none`
sob `prefers-reduced-motion` (o arco continua desenhado).

O player (`liveplay`) já faz isso no anel central desde `2224965`; a linha deve falar a mesma língua.
Prova exigida: `tests/visual/motion.spec.ts` com `transform` amostrado por frame, par
`moving` × `stalled` e o caso de movimento reduzido.

