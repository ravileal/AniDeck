# DESIGN.md — contrato de design do AniDeck

## Propósito

Este arquivo é o contrato legível por agentes para cor, espaçamento e tipografia do front. Ele não
desenha a tela: ele diz **onde cada decisão mora** e o que um agente pode ou não inventar. A paleta
executável vive em `apps/web/src/theme.css` — **74 tokens**: 6 canônicos de app e 68 de
`extendedPalette` para as telas de TV. Os pares nome/valor são inventariados em
`apps/web/src/design-system/design-tokens.json`, e a fonte visual versionada é o documento
`docs/design-system/design-system.figcraft`, com print em `docs/design-system/design-system.png`.
O documento traz os 74 tokens e as **32 primitivas** verificadas do `@ravileal/ui`; `DESIGN.md` é o
índice; os três artefatos abaixo são a decisão.

Nada aqui altera a baseline visual: `tests/visual/baseline.json` continua como referência de
comportamento, e nenhuma cor ou medida existente foi reescrita nesta task.

## Dono único

| Decisão | Dono único | Consumidores |
| --- | --- | --- |
| As 74 cores (6 canônicas + 68 `extendedPalette`) | `apps/web/src/theme.css` (`:root`) | `--ui-*`, CSS das telas, `design-tokens.json`, este contrato |
| Primitivas e variantes (32) | `@ravileal/ui@1.6.5` | imports JSX; nunca reimplementar a decisão |
| Contrato para agentes | `DESIGN.md` | spec, TODO, agentes |
| Fonte visual | `docs/design-system/design-system.figcraft` e `docs/design-system/design-system.png` | revisão visual e print; dev-only, fora do bundle |

Regra de cascata: uma mudança de cor acontece no dono (`theme.css`) e é propagada no mesmo commit
ao JSON e a este contrato; `scripts/design-system/check-tokens.mjs` barra deriva documental nos dois
sentidos (JSON → CSS e CSS → JSON), compara os valores após normalizar whitespace e exige que toda
referência `var(--tv-*)` nos dois CSS tenha declaração — seja no `:root`, seja local na própria
folha (caso de `--tv-ring` em `tvSeries.css`). Nenhum consumidor reimplementa a decisão com literal
próprio.

Os 68 tokens `--tv-*` não são "mais uma paleta": são os valores RGB que as telas de TV já pintavam,
movidos para o dono com o mesmo valor renderizado. `appTokens` no inventário continua significando
as 6 canônicas; as 68 contam como `extendedPalette`.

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

## Fonte visual versionada

`docs/design-system/design-system.figcraft` é gerado por `scripts/design-system/build-figcraft.sh`
a partir do JSON e do inventário, e contém: um swatch por token canônico (6), um swatch com nome e
valor por token da `extendedPalette` (68) e um frame por primitiva verificada (32). O print
`docs/design-system/design-system.png` mede 3328×3424 px (lado maior ≥ 1600 px, medido por PIL).
`check-figcraft.mjs` abre o `document.json` dentro do `.figcraft` e exige todos os nomes do JSON
(hoje 6 + 72 = 78) e as 32 primitivas; existência de um zip não vazio não é evidência suficiente. Nada disso entra no bundle:
os nomes dos artefatos não aparecem em `routes.tsx` nem em `vite.config.*`.

## Verificações manuais fora do gate

O gate de 10 etapas permanece inalterado. Os cinco checkers abaixo são **verificação manual
obrigatória**, executados fora do gate: `GATE: PASS` **não** os cobre e não deve ser apresentado
como evidência de que passaram.

```bash
node scripts/design-system/check-tokens.mjs              # TOKENS_OK, exit 0
node scripts/design-system/inventory.mjs --check        # INVENTORY_OK, exit 0
node scripts/design-system/check-proposal.mjs           # PROPOSAL_OK, exit 0
node scripts/design-system/check-figcraft.mjs           # FIGCRAFT_OK, PNG >= 1600px, exit 0
node scripts/design-system/test-no-hardcoded-colors.mjs # NO_HARDCODED_COLORS_OK, exit 0
node scripts/gate.sh                                    # GATE: PASS (não cobre os cinco acima)
```

O checker de tokens exige os seis pares exatos no JSON e em `theme.css`, mais os 68 pares da
`extendedPalette` e a resolução de todo `var(--tv-*)` nos dois CSS. O inventário compara 11 pins
ratificados (`themeLines=299`, `appTokens=6`, `cssLines=3289`, demais inalterados). O checker do
FigCraft exige documento e print não vazios, lado maior do PNG medido por PIL, o conteúdo dos 74
tokens e 32 primitivas, nenhuma referência aos artefatos em `routes.tsx`/`vite.config.*` e o build
via `figcraft-cli run`/`--out`.

## Limitações e dívidas conhecidas

- **Medidor visual hex-only:** os tokens `--tv-*` são gravados em `rgb()` para preservar o valor
  renderizado que a baseline mediu. O leitor de cor de `tests/visual` reconhece hex; por isso esses
  valores aparecem como `offToken` na leitura do medidor. Não afirmar tolerância zero para cor fora
  da paleta — a baseline permanece intocada, sem regravação e sem afrouxar tolerância.
- **Literais `--ui-*` preexistentes no kit:** `--ui-surface-2: #17273a`, `--ui-border: #24384f`,
  `--ui-text-3: #7b93b0` e os fallbacks antigos em `theme.css` são legado do kit, fora do escopo
  desta conversão. A duplicação `theme.css` ↔ JSON da `extendedPalette` está coberta pelo guard do
  `check-tokens.mjs`; esses literais do kit seguem como dívida registrada em
  `docs/design-system/proposta.md`, sem edição nesta task.
- **Rebuild do FigCraft bloqueado por drift de tokens (fora do rename):** o `document.json` e o
  print versionados foram regerados nesta branch com figcraft para o título `AniDeck`, mas o
  `build-figcraft.sh` completo não roda: `design-tokens.json` tem 72 tokens na `extendedPalette`
  enquanto o script fixa 68 (`Error: expected 68 extended tokens, got 72`), o `check-tokens.mjs`
  acusa `extended token inesperado --tv-brand-blue` e o `check-figcraft.mjs` acusa ausentes
  `--tv-brand-from`, `--tv-brand-to`, `--tv-brand-cyan`, `--tv-brand-grad`. O drift é anterior a
  este rename (o artefato em HEAD já não tinha os quatro tokens). Consolidação e rebuild completo:
  `Ctrl-9` em `TODO.md`.
- **`VISUAL=1`:** seis specs `tv-nav` pré-existentes falham por ratchet de interação, inclusive em
  HEAD limpo. A conversão encerra com a baseline intocada e `pnpm visual` verde; `VISUAL=1` fica
  como item aberto, com waiver em `docs/TODO.md`, no plano e no spec. Os testes `tv-nav` não foram
  alterados.

## Referências

- Proposta de melhoria e evolução: [`docs/design-system/proposta.md`](docs/design-system/proposta.md)
- Inventário verificado: [`docs/design-system/inventory.md`](docs/design-system/inventory.md)
- Fonte visual: [documento FigCraft](docs/design-system/design-system.figcraft) e [print PNG](docs/design-system/design-system.png)
