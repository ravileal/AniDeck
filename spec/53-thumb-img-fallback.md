Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 53 — Thumb quebrada cai pro placeholder (fallback de erro na UI)

## Problema (medido em produção, 2026-12-15)

Com a guarda de fonte viva (spec 52) no ar, episódios em download ativo seguem exibindo **ícone de imagem quebrada** quando o player responde 404 à thumb (bytes do frame ainda não baixados — recusa correta do player, spec 05/06 dele): o `<img>` da thumb não tem tratamento de erro, então o navegador desenha o ícone de erro sobre o placeholder numérico que já existe por baixo no card. Sintoma medido: E14/E16 do Fullmetal com ícone quebrado no canto do card durante download.

## Contrato da mudança

No componente de thumb do episódio (web/TV, onde ele morar hoje): erro de carregamento da imagem (onError) esconde o `<img>` e mostra o placeholder numérico já existente no card; sucesso não muda nada. Se o enricher já tiver acesso barato à cobertura (bytes baixados do arquivo no DTO), emitir `thumbUrl` só com fonte coberta é aceitável **desde que declarado** — o obrigatório desta frente é o fallback de UI, que cobre também thumb local apagada entre a lista e o fetch.

## Owner paths (só estes)

- Componente(s) web que renderizam a thumb do episódio em `apps/web/src/` (localizar o atual; TV e desktop se separados)
- `apps/api/src/progress/episode-list.enricher.ts` / `player/thumb.ts` **somente se** o gating por cobertura for escolhido (declarar)
- Specs dos componentes tocados em `apps/web/src/`

## Ban-list (não tocar)

- Regra de emissão da spec 52 além do item acima (fontes, versões `v=`)
- Player/liveplay (frente irmã spec 06 dele), API de fila/download

## Critério de aceite (antes/durante/depois, asserção dupla)

- **U1 erro → placeholder:** thumb retorna erro/404 → o `<img>` some e o placeholder (número) está visível; antes: ícone quebrado (RED em jsdom disparando error no img).
- **U2 sucesso intacto:** thumb 200 → imagem visível, placeholder não sobreposto (asserção existente mantida).
- **U3 suítes:** testes do componente + suíte web completa verdes; api intocada ou verde se o enricher for tocado.

## Prova exigida no retorno

RED no U1 contra o componente atual; contagens exatas das suítes tocadas; onde o fallback morou (componente/hook) e se o enricher mudou (com motivo).
