# Spec 29 — diagnóstico da tag "cancelando" no clique

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: discovery, read-only. Não edite arquivos.

## Contrato

Achar por que a tag do episódio passa a dizer "Cancelando" no instante em que o botão de cancelar é clicado, antes da confirmação. O correto: a tag só muda para "Cancelando" depois que o usuário confirmar.

## Owner paths (somente leitura)

- `apps/web/src/tv/episode/statusTag.ts`
- `apps/web/src/tv/episode/episode-card/media-item/double-button/**`
- `apps/web/src/tv/episode/episode-card/service/**`
- `apps/web/src/tv/episode/state.ts`, `useEpisodeActions.ts`, `TvSeriesPage.test.tsx`, `EpisodeCard.test.tsx`
- `apps/web/src/pages/**` se a tela comum tiver o mesmo padrão.

## Ban-list

- Nenhuma edição, download, restart, push ou merge.
- Não confundir com as correções já feitas: arredondamento 99% e texto "Iniciando download".
- Nenhuma conclusão sem `arquivo:linha`.

## Critério de aceite

1. Cadeia do estado de cancelamento: clique → estado transiente → tag, com `arquivo:linha` em cada elo.
2. O estado transiente exato que a tag lê no clique (`cancel-pending`, `confirming`, `armed` etc.) e por que ele já produz "Cancelando".
3. O estado que representa confirmação efetiva e aonde ele nasce, para a tag passar a usar esse.
4. Testes que hoje fixam "Cancelando" no clique, com `arquivo:linha`, e o nome do teste de regressão necessário.
5. Hipótese mínima com risco: não atrasar o timeout visual do próprio botão, não confundir com duplo clique, e não mudar o texto de confirmação.

## Formato de saída

Curto: cadeia com `arquivo:linha`, estado culpado, estado correto, testes afetados e hipótese mínima.
