Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 54 — Fronteira das janelas da splash segue o contorno do D, não retângulos

## Problema (relato do operador + geometria medida, 2026-12-16)

Na animação inicial da TV (`TvSplash`, `apps/web/src/tv/tv.css`):
1. **À esquerda do D, no começo:** borda preta grossa encostada na haste do D.
2. **À direita do D:** no topo e embaixo, parece um JPG sem transparência — borda
   preta cortando o lado direito.

## Causa (medida no código e no asset renderizado 1600×900)

As três camadas são o mesmo `splash-lockup.svg` inteiro, cada uma cortada por um
**retângulo** `clip-path: inset(...)` (`.tv-splash-window[data-splash-side=...]`,
`.tv-splash-logo[data-splash-layer='mark']`):

- D no asset: x 694–915, y 321–578 (bbox alfa medido).
- Janela «Ani»: `inset(39% 58.7% 38% 18.4%)` → borda direita em x≈661, ou seja
  **33 px antes da haste do D (694)**. As letras deslizam e somem no ar, antes do
  D; entre a borda da janela e a haste sobra uma faixa preta morta que lê como
  borda grossa à esquerda do D.
- Janela «eck»: `inset(39% 18.4% 38% 57.2%)` → borda esquerda **vertical reta**
  em x≈915 entre y=351 e y=558, com cortes horizontais em y=351 e y=558. A curva
  direita do D varia de x≈800 no topo/fim até 915 no meio: as letras emergem
  cortadas pela reta do retângulo, não pela curva — o corte reto no topo e na
  base do lado direito.
- Janela da marca: `inset(32% 41% 32% 41%)` → x 656–944, y 288–612. Hoje as
  quatro bordas caem em zona transparente do asset (não cortam o D), mas declare
  isso com prova ou troque pelo mesmo tratamento de contorno.

## Contrato da mudança

As fronteiras de «Ani» e «eck» passam a seguir o **contorno real do D** (haste à
esquerda; curva à direita, topo e base inclusos), derivado de medição do asset
(bbox/contorno alfa ou o path `#dClip` do próprio SVG) — não de retângulo
`inset()` nem de chute visual. Sua escolha de mecanismo, UMA destas (justifique):

- **(a)** `clip-path: polygon(...)` denso em % (sempre escala com o lockup),
  com pontos sobre o contorno medido do D; ou
- **(b)** assets SVG por camada gerados dos grupos de `splash-lockup.svg`
  (`#wordmark-ani`, `#wordmark-eck`, `#mark`) com máscara recortando a pegada
  do D nas camadas de palavra.

Fora a fronteira, **nada muda**: coreografia, tempos, cores, cartas, zoom,
`SPLASH_*`, frame estático da shell (`brand-first-frame`) e o SVG fonte ficam
como estão. A cópia espelhada em `webos/index.html` (CSS morto da stage, mas
comparado literalmente por `TvShellPage.test.tsx`) acompanha a decisão — mesma
string ou teste ajustado com justificativa no retorno.

## Owner paths (só estes)

- `apps/web/src/tv/tv.css` (só as regras das janelas/camadas da splash)
- `apps/web/src/tv/TvSplash.tsx` (só se o mecanismo (b) trocar os `src`)
- `apps/web/public/brand/` (só assets novos do mecanismo (b), se escolhido)
- `webos/index.html` (só o espelho das strings da splash)
- Testes: `apps/web/src/tv/TvShellPage.test.tsx`, `TvSplashLoader.test.tsx`,
  `splashDeck.test.ts` (só onde pinam o mecanismo antigo)
- `scripts/splash-fidelity.mjs` somente se a captura precisar (declare)
- `TODO.md` (item S77)

## Ban-list (não tocar)

- Timings/keyframes/cards/zoom da splash; `design/source/splash.gif`
- `splash-lockup.svg` fonte (se (b): gerar cópias, não editar o original)
- Shell: script de handoff, `brand-first-frame`, `appinfo.json`
- Qualquer outra tela/componente

## Critério de aceite (antes/durante/depois, asserção dupla)

Captura no mesmo método antes/depois (playwright com `getAnimations().pause()`
+ `currentTime`, como `scripts/splash-fidelity.mjs`, 1920×1080), frames nos
instantes 0 / 1100 / 1700 / 2100 / 2600 / 2900 ms:

- **D1 esquerda sem faixa morta:** em t=1100 e t=1700, as letras de «Ani» em
  slide alcançam a haste do D sem sumir antes: não existe faixa preta entre a
  última letra visível e a haste além do espaçamento do próprio asset
  («i» termina em x≈629, haste em 694 no asset; a letra desliza até a haste).
  Antes: corte visível 33 px antes da haste (RED).
- **D2 direita sem corte reto:** em t=1700/2100, «eck» emerge somente onde a
  curva do D termina — nenhuma aresta vertical/horizontal reta de janela
  visível no topo, meio ou base do lado direito do D; nenhum pedaço de letra
  flutuando à direita da curva antes de encostar nela. Antes: corte em x=915
  com y 351–558 (RED).
- **D3 frame final idêntico:** t=2900 (só marca + cartas) pixel-idêntico ao de
  antes (diff zero ou só AA de borda declarado).
- **D4 regressão:** testes pinados antigos atualizados sem enfraquecer
  asserção (comparar deleções); suítes focadas da splash + `nx test web`
  verdes com contagens; o teste novo de regressão falha no CSS atual e passa
  no novo (RED→GREEN no retorno).

## Prova exigida no retorno

- `before.gif` e `after.gif` (3 s, 1920×1080 ou 960×540 reduzido, em
  `/tmp/opencode/splash-d-fix/`, **não commitados**) + crops do D em
  t=1100/2100 antes/depois.
- Comando exato de captura (servidor, script, instantes).
- Como o contorno foi derivado (fonte: alfa do PNG renderizado, `#dClip`,
  outro) e o mecanismo escolhido (a/b) com o motivo.
- Contagens exatas RED/GREEN e suítes; desvios declarados.
- **NÃO commitar, NÃO pushar, NÃO mergear, NÃO deployar** — o operador aprova
  o GIF primeiro; o gestor fecha gate/commit depois.
