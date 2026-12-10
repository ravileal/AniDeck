# DESIGN.md — contrato de design do anime-tracker

## Propósito

Este arquivo é o contrato legível por agentes para cor, espaçamento e tipografia do front. Ele não
desenha a tela: ele diz **onde cada decisão mora** e o que um agente pode ou não inventar. A paleta
executável vive em `apps/web/src/theme.css`, os pares nome/valor são inventariados em
`apps/web/src/design-system/design-tokens.json`, e a fonte visual versionada é o documento
`docs/design-system/design-system.figcraft`, com print em `docs/design-system/design-system.png`.
`DESIGN.md` é o índice; os três artefatos abaixo são a decisão.

Nada aqui altera a baseline visual: `tests/visual/baseline.json` continua como referência de
comportamento, e nenhuma cor ou medida existente foi reescrita nesta task.

## Dono único

| Decisão | Dono único | Consumidores |
| --- | --- | --- |
| As 6 cores da paleta | `apps/web/src/theme.css` (`:root`) | `--ui-*`, CSS das telas, `design-tokens.json`, este contrato |
| Primitivas e variantes | `@ravileal/ui@1.6.5` | imports JSX; nunca reimplementar a decisão |
| Contrato para agentes | `DESIGN.md` | spec, TODO, agentes |
| Fonte visual | `docs/design-system/design-system.figcraft` e `docs/design-system/design-system.png` | revisão visual e print; dev-only, fora do bundle |

Regra de cascata: uma mudança de cor acontece no dono (`theme.css`) e é propagada no mesmo commit
ao JSON e a este contrato; `scripts/design-system/check-tokens.mjs` barra deriva documental. Nenhum
consumidor reimplementa a decisão com literal próprio.

## Tokens canônicos

Seis pares nome/valor, idênticos em `theme.css` e em `design-tokens.json`:

| Token | Valor | Papel |
| --- | --- | --- |
| `--bg` | `#0b1422` | Fundo da página e do shell; camada base de todas as telas |
| `--surface` | `#101c2e` | Superfície elevada de cards, painéis e linhas |
| `--text` | `#eaf0f8` | Texto primário: títulos, corpo e controles |
| `--muted` | `#9fb4cd` | Texto secundário: metadados, dicas e rótulos inativos |
| `--accent` | `#00c9a7` | Ênfase interativa: links, foco e estado positivo |
| `--danger` | `#f87171` | Ênfase destrutiva e de erro: ações falhas e alertas |

Papel de cada cor, em uso:

- `--bg` — o azul quase preto do modo escuro; o produto é um bibliotecário de mídia caseiro que
  vive ao lado de uma TV, então escuro é o padrão (`color-scheme: dark`).
- `--surface` — o azul da superfície que se destaca do fundo; é o fundo de cards, modais e linhas
  de lista, nunca uma cor de texto.
- `--text` — o quase branco de contraste alto; vai em títulos, parágrafos e valores de controles.
- `--muted` — o azul claro dessaturado da informação de apoio; contagem de episódios, datas e
  rótulos que não competem com a ação principal.
- `--accent` — o verde-água saturado do que é clicável ou bem-sucedido; link, foco e confirmação.
  Uso pontual: o valor é forte o bastante para virar ruído se pintar superfícies grandes.
- `--danger` — o vermelho de erro e destruição; falha de job, item em erro e ação de remover.
  Não é cor de aviso neutro: use `--muted` para estado histórico ou desligado.

Light theme não existe hoje; se entrar, sobrescreve os seis tokens em `[data-theme]`, sem criar uma
segunda paleta em outro arquivo.

## Espaçamento

- Piso de **12px** para todo gap ou padding **novo**: a menor distância entre blocos e entre
  controles é 12px. Abaixo disso, a composição lê como colagem, não como sistema.
- Escala de novas decisões: `12px` (gap de toolbar, blocos relacionados), `24px` (seções) e `48px`
  (bordas do conteúdo). Múltiplos de 12 mantêm o ritmo vertical.
- Os `8px` já medidos em `theme.css` (`.app-config`, `.app-config-loading`) são legado do kit,
  preservados: não são reescritos nesta task, e nenhuma mudança deles entra sem regravar a baseline
  visual. O piso vale para o que for criado a partir de agora.
- O piso de **12px também é de fonte**: nenhum texto visível abaixo de 12px. O gate visual mede
  `minFont` por rota e viewport, junto com colunas de grid, `gap`, boxes e overflow horizontal.

## Tipografia

- Stack: `system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif` — a mesma de
  `theme.css`, herdada por `body`; não trocar por fonte externa nem redefinir por componente.
- `line-height: 1.5` no corpo; `-webkit-font-smoothing: antialiased`.
- Hierarquia vem de tamanho e peso, não de cor nova: títulos usam `--text`, metadados usam
  `--muted`, links usam `--accent`.
- Piso de 12px por texto visível, medido pelo gate visual; jsdom não tem motor de layout e não
  prova essa regra.

## Mapeamento para `--ui-*`

`theme.css` deriva as variáveis do kit a partir dos tokens de app, sem CSS framework e sem segunda
fonte de verdade:

| Token de app | Variável `@ravileal/ui` |
| --- | --- |
| `--bg` | `--ui-bg: var(--bg)` |
| `--surface` | `--ui-surface: var(--surface)` |
| `--text` | `--ui-text: var(--text)` |
| `--muted` | `--ui-text-2: var(--muted)` |
| `--accent` | `--ui-accent: var(--accent)` |
| `--danger` | `--ui-red: var(--danger)` |

As demais variáveis `--ui-*` (por exemplo `--ui-surface-2`, `--ui-border`, `--ui-text-3` e sombras)
são valores do kit ou legado em discussão, listados em `docs/design-system/proposta.md`; código novo
não deve simplificar uma nova decisão de cor nelas. Se um valor precisar mudar, muda no dono e
cascateia — nunca um fallback paralelo em CSS de tela.

## Verificação

```bash
node scripts/design-system/check-tokens.mjs    # TOKENS_OK, exit 0
node scripts/design-system/check-figcraft.mjs  # FIGCRAFT_OK, PNG >= 1600px, exit 0
node scripts/gate.sh                           # GATE: PASS
```

O checker de tokens exige os seis pares exatos no JSON e em `theme.css`, sem token ausente, extra,
duplicado ou divergente. O checker do FigCraft exige documento e print não vazios, lado maior do
PNG medido por PIL, nenhuma referência aos artefatos em `routes.tsx`/`vite.config.*` e o build via
`figcraft-cli run`/`--out`. A baseline visual fica intocada: `VISUAL=1` é opt-in e não é parte desta task.

## Referências

- Proposta de melhoria e evolução: [`docs/design-system/proposta.md`](docs/design-system/proposta.md)
- Inventário verificado: [`docs/design-system/inventory.md`](docs/design-system/inventory.md)
- Fonte visual: [documento FigCraft](docs/design-system/design-system.figcraft) e [print PNG](docs/design-system/design-system.png)
