# Spec 40 — fechar os gaps da splash vs o GIF

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. TDD/medição primeiro. Sem push, merge, deploy sem autorização nova.

## Contrato

A splash atual (`apps/web/src/tv/TvSplash.tsx` + `tv.css`, asset `apps/web/public/brand/splash-lockup.svg`) tem a animação, mas o operador ainda vê diferenças para o GIF (`design/source/splash.gif`, 30 frames, 640×360, 10 fps). Fechar os gaps medidos, nesta ordem:

1. Rodar a fidelidade atual e listar os piores frames (SSIM, bbox, diff): `node scripts/splash-fidelity.mjs` (sobe o dev server na 5300 se necessário; se o ambiente impedir, reproduza o método do script com servidor local equivalente e prove com números).
2. Comparar frame a frame com `apps/web/src/tv/evidence/splash-gif-side-by-side.png` e `splash-gif-contact.png`: timing/easing dos beats, posição/escala de `Ani`/`D`/`eck`, oclusão sob o D, cartas do leque (forma, cor, ângulo, ordem, opacidade), fundo e gradientes.
3. Corrigir só onde o número/visual mostra gap. Suspeitos iniciais a confirmar por medição (não são ordens): fundo radial azulado em `tv.css` vs preto puro do GIF; cartas como retângulos sólidos largos vs slivers finos atrás do D; easing linear/discretização dos beats das palavras; origem do zoom (centro do frame vs centro do D); gradiente do D bandeado.

## Owner paths (escrita permitida)

- `apps/web/src/tv/tv.css` (somente a seção splash)
- `apps/web/src/tv/TvSplash.tsx` (somente se a estrutura de camadas/timing precisar)
- `apps/web/public/brand/splash-lockup.svg` e cópia `webos/splash-lockup.svg` (somente se o gap for do asset/gradiente)
- `apps/web/src/tv/TvShellPage.test.tsx` / `TvSplash` testes somente para pinar o comportamento novo
- `scripts/splash-fidelity.mjs` somente se o método falhar no ambiente atual — justificar.

## Ban-list

- Não reintroduzir vídeo/WebP animado do GIF nem upscale de bitmap.
- Não mexer no shell webOS além da cor do campo escuro, se o fundo mudar (ele hoje é só campo escuro + handoff rápido; a coreografia é só do app).
- Não alterar texto "Iniciando download", 99%, comportamento de cancelamento, backend, hub, infra.
- Não enfraquecer testes nem tolerâncias do script de fidelidade para "passar".

## Critério de aceite

1. Baseline medida antes da correção: pior frame, SSIM médio e bbox por beat (0, 1100, 1500, 2100, 2900 ms), com saída do script.
2. Depois da correção: SSIM médio e pior frame **melhores** que o baseline; razão de bbox por beat dentro de 2% da referência (ou justificativa medida onde o GIF rasterizado não permite).
3. Contact sheet/side-by-side novos em `apps/web/src/tv/evidence/` (ou `/tmp/opencode`) mostrando os beats; conferidos visualmente por você.
4. Fundo igual ao GIF (preto puro onde o GIF é preto), sem halo azulado residual, salvo se a medição provar que o GIF também tem.
5. `node scripts/gate.sh` → `GATE: PASS` com números reais; `pnpm visual` se houver screenshot de splash no baseline.
6. `git diff --stat`/`git status --short` com só arquivos autorizados; nenhum commit.

## Formato de saída

Curto: baseline (pior frame/SSIM), gaps corrigidos com `arquivo:linha`, depois (SSIM/pior frame/bbox), gate, diff stat.
