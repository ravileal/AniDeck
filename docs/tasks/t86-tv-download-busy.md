Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# T86 — O botão `Baixar` da TV mostra o carregamento da fila

Branch: `tv-download-busy`

## Problema

Na tela de série da TV, entre o OK e o `POST …/watch` a linha fica em `queuing`/`waiting` e o card
só marca `aria-busy`/`data-pending`; o botão `Baixar` que acabou de ser apertado não muda. O desktop
já resolve isso no `episode-download` (arco de progresso no próprio controle). Na TV o controle é o
`DownloadCorner` de 46 px, e o único sinal é um spinner de 16 px no meio da linha de meta — longe do
botão que recebeu o foco e o OK do controle remoto.

## Contrato

Enquanto a linha da TV estiver em `queuing` ou `waiting`, o `DownloadCorner` (as duas variantes:
`action: 'download'` e `action: 'retry'`) passa a carregar o anel de espera:

- atributo `data-download-busy="true"` no `<button>`;
- `aria-busy="true"`;
- um `<span class="tv-series-download-ring" aria-hidden="true">` dentro do botão.

Fora dessas duas fases (`none`, `error`) o botão não pode ter o atributo, nem `aria-busy`, nem o
anel. O glifo do download continua presente nos dois casos, o botão continua habilitado (a navegação
espacial da TV não pode pular o controle) e o `onClick` continua disparando uma única vez.

O anel usa a técnica do `.tv-series-delete-ring` já existente: `position: absolute; inset: 0`,
`conic-gradient` na cor de acento, mascarado para virar aro, girando com
`animation: tv-series-download-spin 900ms linear infinite`. Em `prefers-reduced-motion: reduce` o
anel aparece sem girar (`animation: none`).

## Owner paths (só estes podem mudar)

- `apps/web/src/tv/episode/episode-card/still/buttons.tsx` — o `DownloadCorner`.
- `apps/web/src/tv/tvSeries.css` — regras e keyframes do anel.
- `apps/web/src/tv/episode/EpisodeCard.test.tsx` — testes de componente.
- `apps/web/src/tv/TvSeriesPage.test.tsx` — jornada antes/durante/depois.
- `docs/tasks/t86-tv-download-busy.md` — este spec (só a seção Resultado, se pedida).
- `TODO.md` — itens 2–5 e 7 da seção `tv-download-busy` (progresso e prova de cada passo).

## Ban-list

- Não tocar em `pages/queue-screen/*` nem em `pages/components/episodeActions.css` (o desktop já tem
  o comportamento e o `tests/visual/motion.spec.ts` o mede).
- Não alterar `pending.ts`, `useEpisodeActions.ts`, `useStartWatch.ts`, `display.ts`, `actionsFor`
  ou qualquer shape de estado: o anel é pintura, não decisão.
- Não pôr `disabled` no botão, nem trocar `aria-label`, nem mexer no `tabIndex`.
- Não editar baseline visual, `tests/visual/*`, `tests/tv-anim/*` nem `scripts/gate.sh`.
- Não remover o spinner de 16 px da meta; ele atende outro caso (espera do player).

## Critérios de aceite (cada item com prova)

| # | Critério | Prova exigida |
| --- | --- | --- |
| A1 | `queuing` → botão com `data-download-busy="true"`, `aria-busy="true"` e `.tv-series-download-ring` | teste de componente verde em `EpisodeCard.test.tsx` |
| A2 | `waiting` → mesmo comportamento de A1 (variante coberta) | teste de componente verde |
| A3 | `none` e `error` → sem atributo, sem `aria-busy`, sem anel; glifo presente | asserções negativas verdes |
| A4 | variante `retry` também recebe o anel | teste de componente verde |
| A5 | apertar enquanto `queuing` dispara o handler exatamente 1 vez | teste de interação verde |
| A6 | CSS define `tv-series-download-spin` com `900ms linear infinite` e desliga em `prefers-reduced-motion` | teste de contrato lendo `tvSeries.css` (helpers `seriesCss()`/`cssRule()` já existentes) |
| A7 | Jornada: ANTES sem anel, DURANTE (`POST` pendente) com anel e `data-pending="queuing"`, DEPOIS sem anel e sem `data-pending` | teste em `TvSeriesPage.test.tsx`, com asserção positiva e negativa nos três pontos |
| A8 | Nenhuma regressão: `pnpm -s exec nx test web` verde | saída do comando no resumo |
| A9 | `node scripts/gate.sh` imprime `GATE: PASS` | saída do comando no resumo |

## Regressão pinada

O par A1/A3 é a falha-antes/passa-depois: escrever primeiro o teste de A1 e vê-lo vermelho (o
`DownloadCorner` atual não tem atributo nem anel), depois a implementação, então A2–A7. Commit único
`feat(tv): spin the download corner while the queue answers` com os testes no mesmo commit.

## Resultado

| # | Veredito | Prova |
| --- | --- | --- |
| A1 | PASS | `EpisodeCard.test.tsx:515`, `buttons.tsx:85-95`; `nx test web -- EpisodeCard` → `47 passed (47)` |
| A2 | PASS | `EpisodeCard.test.tsx:528`; mesma suíte de 47 |
| A3 | PASS | `EpisodeCard.test.tsx:537` (`none`/`error`, asserção negativa + glifo); mesma suíte de 47 |
| A4 | PASS | `EpisodeCard.test.tsx:549`; mesma suíte de 47 |
| A5 | PASS | `EpisodeCard.test.tsx:564` (handler `download` 1 vez); mesma suíte de 47 |
| A6 | PASS | `TvSeriesPage.test.tsx:2693`, `tvSeries.css:688-724` (900ms linear infinite, reduced motion `none`); `nx test web -- TvSeriesPage` → `136 passed (136)` |
| A7 | PASS | `TvSeriesPage.test.tsx:1753` (antes/durante/depois, positivo e negativo); mesma suíte de 136 |
| A8 | PASS | `pnpm -s exec nx test web` → `137 passed (137)`, `1661 passed (1661)` |
| A9 | PASS | `node scripts/gate.sh` → `GATE: PASS` (8/10 steps green; player-contract e visual pulados sem player/`VISUAL=1`) |

Falha-antes pinada: com `buttons.tsx` revertido ao commit anterior (suíte final, 47 testes),
`nx test web -- EpisodeCard` → `3 failed | 44 passed (47)`: A1 (`EpisodeCard.test.tsx:518`), A2
(`:531`) e A4 (`:558`), todos com `data-download-busy` nulo. A3 e A5 seguem verdes porque medem
ausência e o handler, que não dependem do anel.
