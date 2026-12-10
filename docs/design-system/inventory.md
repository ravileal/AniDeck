# Inventário verificado — design system do anime-tracker

Medições sobre `apps/web/src` no worktree `ds/conversao` (commit `b7b6c38`; pins ratificados na fix wave do review final). Todo número
abaixo foi medido antes de ser escrito; `--check` compara com os pins do spec e **nunca**
reescreve um pin para passar.

```bash
node scripts/design-system/inventory.mjs          # JSON com as 11 métricas
node scripts/design-system/inventory.mjs --check  # INVENTORY_OK ou divergência, exit 1
```

## Métricas

| Métrica | Medido | Pin | Evidência (`arquivo:linha`) | Comando exato |
| --- | ---: | ---: | --- | --- |
| `themeLines` | 299 | 299 | `apps/web/src/theme.css:1` (última linha `:299`) | `wc -l apps/web/src/theme.css` |
| `appTokens` | 6 | 6 | `apps/web/src/theme.css:27` (`:27`–`:32`, `--bg` … `--danger`; os 68 `--tv-*` de `:39`–`:109` ficam de fora) | `node scripts/design-system/inventory.mjs` |
| `uiVariables` | 38 | 38 | `node_modules/.pnpm/@ravileal+ui@1.6.5_react-dom@18.3.1_react@18.3.1__react@18.3.1/node_modules/@ravileal/ui/dist/styles.css:2` (38 nomes distintos) | `grep -oE -- '--ui-[a-zA-Z0-9-]+' "$UI/dist/styles.css" \| sort -u \| wc -l` |
| `tsxTotal` | 215 | 215 | `apps/web/src/App.tsx:1` (amostra; 215 no total) | `find apps/web/src -name '*.tsx' -type f \| wc -l` |
| `tsxProd` | 141 | 141 | `apps/web/src/App.tsx:1` (amostra; exclui `*.test.tsx`/`*.spec.tsx`) | `find apps/web/src -name '*.tsx' -type f ! -name '*.test.tsx' ! -name '*.spec.tsx' \| wc -l` |
| `tsxTest` | 74 | 74 | `apps/web/src/pages/AnimePreviewPage.test.tsx:1` (amostra) | `find apps/web/src -name '*.tsx' -type f \( -name '*.test.tsx' -o -name '*.spec.tsx' \) \| wc -l` |
| `cssFiles` | 8 | 8 | `apps/web/src/tv/tv.css:1` (amostra; `theme.css` medido à parte) | `find apps/web/src -name '*.css' -type f ! -name 'theme.css' \| wc -l` |
| `cssLines` | 3289 | 3289 | `apps/web/src/tv/tvSeries.css:1` (1454 linhas, o maior dos 8) | `find apps/web/src -name '*.css' -type f ! -name 'theme.css' -print0 \| xargs -0 cat \| wc -l` |
| `imports` | 103 | 103 | `apps/web/src/App.tsx:2` (`import { … } from '@ravileal/ui'`) | `grep -rn -- "from '@ravileal/ui'" apps/web/src \| wc -l` |
| `importFiles` | 100 | 100 | `apps/web/src/main.tsx:3` (import de efeito colateral, contado como menção) | `grep -rl -- '@ravileal/ui' apps/web/src \| wc -l` |
| `primitives` | 32 | 32 | `apps/web/src/App.tsx:2` (amostra; lista completa abaixo) | `node scripts/design-system/inventory.mjs` |

## Definições

- `themeLines`: contagem de `\n` de `apps/web/src/theme.css`, equivalente a `wc -l`.
- `appTokens`: nomes `--*` distintos declarados dentro de `:root` em `theme.css`, exceto `--ui-*` e
  os 68 `--tv-*` da `extendedPalette`. Os seis aparecem em `apps/web/src/theme.css:27`–`:32` com
  valores `#0b1422`, `#101c2e`, `#eaf0f8`, `#9fb4cd`, `#00c9a7`, `#f87171`.
- `uiVariables`: nomes `--ui-*` distintos no `dist/styles.css` do `@ravileal/ui@1.6.5` instalado,
  começando em `.../dist/styles.css:2` (`--ui-bg`). Não são variáveis do `theme.css`.
- `tsxTotal` = `tsxProd` + `tsxTest`. Teste = sufixo `.test.tsx` ou `.spec.tsx`.
- `cssFiles`/`cssLines` excluem `theme.css`, que entra sozinho como `themeLines`.
- `imports`: declarações `import … from '@ravileal/ui'` (inclui `import type`); o import lateral
  `import '@ravileal/ui/styles.css'` em `apps/web/src/main.tsx:3` **não** entra aqui.
- `importFiles`: arquivos que contêm o especificador `@ravileal/ui` em qualquer lugar
  (`grep -rl`). Os quatro que não têm declaração `from` são `apps/web/src/main.tsx:3`,
  `apps/web/src/pages/components/clampedBox.ts:16`, `apps/web/src/pages/components/icons.tsx:4`
  e `apps/web/src/theme.css:7`.
- `primitives`: nomes distintos de componentes `@ravileal/ui` **renderizados como JSX em
  `apps/web/src` produção** (`.tsx` exceto `*.test.tsx`/`*.spec.tsx`). Só entram ligações de
  runtime presentes no mesmo arquivo do tag `<Nome …>`; hooks (`useToast`) e imports
  `import type` (`DataTableColumn`, `ItemGridLayout`) ficam de fora.

### Primitivas medidas (32)

`Alert`, `Badge`, `Button`, `Card`, `CardBody`, `CopyValue`, `DataTable`, `EmptyState`,
`FormField`, `IconButton`, `Item`, `ItemGrid`, `ListCard`, `ListRow`, `Modal`, `NumberField`,
`NumberStepper`, `PageHeader`, `ProgressBar`, `Radio`, `Section`, `Select`, `Skeleton`,
`Spinner`, `Switch`, `Tabs`, `TagInput`, `TextInput`, `Textarea`, `ToastProvider`, `Tooltip`,
`ViewSwitcher`.

Variações da mesma medição, para auditoria do pin: **33** se o hook `useToast` for contado como
primitiva; **35** se entrarem também os dois nomes type-only; **28** se agrupadas por arquivo do
kit (`Card`/`CardBody`/`Section` → `Card`, `Button`/`IconButton` → `Button`, `ListCard`/`ListRow` →
`ListScreen`, `ToastProvider`/`useToast` → `Toast`); **27** se contadas só as que aparecem em
pelo menos dois arquivos de produção.

## Ratificação do pin — 26 → 32

O pin `primitives=26` vinha do recon e era erro factual: nenhuma definição mecânica sobre o
código produzia 26. O controller ratificou a definição acima (componentes renderizados em JSX
na produção, sem hooks nem `import type`) e o valor canônico **32**, prevalecendo a intenção do
spec de "fatos provados contra o código" sobre o número do recon. Spec, plano e brief foram
corrigidos para 32; o script mede 32 e `--check` fecha verde:

```
$ node scripts/design-system/inventory.mjs --check
INVENTORY_OK
```

## Ratificação dos pins após a Task 6 — 222→299 e 3282→3289

A Task 6 adicionou 68 tokens `--tv-*` a `theme.css` (77 linhas, incluindo comentários e o
`--tv-ring-mask` multilinha) e 7 linhas aos CSS de tela. O controller ratificou `themeLines=299` e
`cssLines=3289`; `appTokens` continua significando os 6 tokens canônicos — `--tv-*` entra na
`extendedPalette`, não nessa métrica. Os outros oito pins seguem inalterados (`uiVariables=38`,
`tsxTotal=215`, `tsxProd=141`, `tsxTest=74`, `cssFiles=8`, `imports=103`, `importFiles=100`,
`primitives=32`).

RED medido no HEAD `b7b6c38`: `themeLines: measured=299 pin=222`, `appTokens: measured=74 pin=6`,
`cssLines: measured=3289 pin=3282`, exit 1. Após a ratificação, `--check` imprime `INVENTORY_OK`,
exit 0; fixture com o pin antigo voltou a falhar com `themeLines: measured=299 pin=222`, exit 1.
