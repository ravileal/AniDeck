Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 85 — Fullscreen no app Android e auto-hide do botão do player

## Objetivo

Corrigir dois defeitos do botão de fullscreen entregue na spec 84, reportados pelo operador:

1. **No modo app (Android/Tauri) o fullscreen não funciona**; no browser funciona.
2. **O botão de fullscreen não se esconde** após alguns segundos de inatividade como o OSD do
   player.

## Causa medida

- **App Android:** a WebView não implementa fullscreen de elemento sozinha. Quando a página chama
  `element.requestFullscreen()`, a WebView entrega uma view ao `WebChromeClient.onShowCustomView`;
  o `RustWebChromeClient` do wry 0.58.2 chama `callback.onCustomViewHidden()` na hora e não anexa a
  view, então a página entra e sai do fullscreen no mesmo instante (o `requestFullscreen` resolve,
  mas `fullscreenElement` volta a `null` e o botão nunca muda para `Sair da tela cheia`). Além
  disso, `tao` no Android trata `set_fullscreen` como no-op; o caminho nativo é o `WebChromeClient`
  + barras de sistema em modo imersivo.
- **Web:** o botão `.tv-play-fullscreen` é irmão do host do player, fora do `.pl-stage`. A
  biblioteca esconde o OSD adicionando `is-idle` em `.pl-stage` após 5 s de reprodução sem
  atividade (`IDLE_MS = 5e3`), mas o botão do host não observa esse estado e fica sempre visível.

## Contrato

### Fullscreen no app Android

- `MainActivity` (template versionado em `client/android/MainActivity.kt.template`) envolve o
  `WebChromeClient` instalado pelo wry depois que o Tauri termina de criar a WebView
  (`webView.post`; getter `webChromeClient` só existe a partir da API 26, minSdk do app é 24).
- O wrapper intercepta `onShowCustomView`/`onHideCustomView` e delega inalterados os demais
  callbacks do wry: permissão de mídia, diálogos JS, geolocalização, seletor de arquivos, console,
  título e poster padrão de vídeo.
- Entrar no fullscreen: anexa a view recebida sobre o conteúdo (fundo preto), esconde a WebView,
  esconde as barras de sistema com `WindowCompat`/`WindowInsetsControllerCompat`
  (`BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE`).
- Sair (botão do host, `exitFullscreen`, fim de rota ou Botão Voltar do Android): remove a view,
  mostra a WebView, restaura as barras de sistema e chama `onCustomViewHidden` para a página
  receber `fullscreenchange`. O callback de voltar do Android só intercepta quando há fullscreen;
  caso contrário devolve o evento ao comportamento padrão do Tauri/Android.
- A página continua usando a mesma Fullscreen API de browser (`requestFullscreen` no `.tv-play` e
  `fullscreenchange`), sem caminho paralelo no front.
- Limitação declarada: API 24–25 não tem getter de `WebChromeClient`; o wrapper fica restrito a
  API >= 26 (o público Android atual do app é API 37 com fallback 16).

### Auto-hide do botão

- O botão acompanha o estado real do OSD do player: observa `class` de `.pl-stage` dentro de
  `.tv-play-host` (`MutationObserver` em `class`/subárvore) e marca `data-idle="true"` quando a
  biblioteca aplica `is-idle`.
- CSS: em `data-idle="true"` o botão some com a mesma transição do `.pl-top` da biblioteca
  (`opacity` + `translateY(-8px)`, 220 ms), fica `pointer-events: none` e `visibility: hidden` ao
  fim da transição (fora do foco/árvore de acessibilidade). Removido `is-idle`, o botão volta a
  aparecer imediatamente.
- O botão continua ausente na tela de aviso e em estados sem player montado; `tv: true`,
  `#player-close` e o rótulo acessível não mudam.

## Owner paths

- `apps/web/src/tv/TvPlayFullscreen.tsx`
- `apps/web/src/tv/TvPlayPage.tsx`
- `apps/web/src/tv/tvPlay.css`
- `apps/web/src/tv/TvPlayPage.test.tsx`
- `client/android/MainActivity.kt.template`
- `client/scripts/android-verify.sh`
- `client/README.md`
- `docs/runbook.md`, `README.md` (contrato do fullscreen no `/play`)
- `spec/85-player-fullscreen-app-autohide.md`
- `TODO.md`
- `quality-baseline.json`

## Ban-list (não tocar)

- `vendor/`, `node_modules/`, `apps/web/src/player/liveplay-player.d.ts`, `useTvPlayMount.ts`
  (`tv: true` preservado), `TvPlayChrome.tsx`
- `scripts/events.json`, `provision.yaml`, `VERSION`, `.github/`, `nginx/nginx.conf`, `webos/`
- Serviços/containers/produção/DNS/avahi/nginx; imagens `hub-executor:trace-95538a3` e
  `hub-executor:local`
- Push/merge/deploy/tag sem ok explícito do operador

## Critério de aceite

- **A1 auto-hide (RED→GREEN):** teste de componente cobre ANTES (player montado, OSD ativo →
  botão presente e `data-idle="false"`), DURANTE (`is-idle` em `.pl-stage` → `data-idle="true"`,
  botão não acionável) e DEPOIS (classe removida → `data-idle="false"`), com asserções positivas
  e negativas; regra CSS `[data-idle="true"]` presente (opacidade 0, `pointer-events: none`,
  `visibility: hidden`).
- **A2 app Android:** template contém o wrapper/`onShowCustomView`/`onHideCustomView`, barras de
  sistema, tratamento do voltar e delegação dos callbacks do wry; `android-verify.sh` exige os
  marcadores no template e no dex do APK; `bash -n` nos scripts tocados.
- **A3 regressão:** `node scripts/gate.sh` → `GATE: PASS`; `pnpm -s format:check`; `git diff
  --check`; `pnpm -s quality` (baseline atualizado só para arquivos alterados).
- **A4 visual:** prints do player em mobile e desktop mostrando o botão visível (OSD ativo) e
  oculto (`is-idle`); `web-design-guidelines` carregada e validada.
- **A5 review:** reviewer read-only separado confere itens de aceite e prints; bloqueantes
  corrigidos.
- **A6 docs/commits:** spec 85, Result, `TODO.md` e docs atualizados; commits com paths
  explícitos na branch; worktree limpa; sem push/merge/deploy sem ok.

## Riscos / não medido

- Sem KVM no host, o emulador TCG tem crash determinístico do renderer WebView (spec 73/78);
  fullscreen em Android será provado pelo build do APK + dex/manifest e revisão do fluxo; o
  operador valida no celular real.
- A API 24–25 fica sem fullscreen nativo no app (sem getter de `WebChromeClient`); declarado.
- A biblioteca decide o idle olhando `video.paused`; em pausa o OSD fica visível e o botão
  acompanha o OSD (não some sozinho em pausa).

## Result

- **A1 auto-hide:** `apps/web/src/tv/TvPlayFullscreen.tsx` ganhou `usePlayerIdle(hostRef, active)` (MutationObserver em `class`/subárvore; lê `.pl-stage.is-idle`) e o botão recebe `data-idle`. `apps/web/src/tv/TvPlayPage.tsx` só marca idle com player montado/sem falha. `apps/web/src/tv/tvPlay.css` aplica fade/`translateY(-8px)`/`pointer-events:none`/`visibility:hidden` atrasado (220ms), com `prefers-reduced-motion: reduce`. Teste `TvPlayPage.test.tsx` cobre ANTES/DURANTE/DEPOIS (`data-idle false -> true -> false`, `aria-label` preservado, `aria-hidden`/`tabIndex` no idle) e regra CSS. Prova: RED `2 failed | 39 passed (41)`; GREEN `41 passed (41)`.
- **A2 app Android:** `client/android/MainActivity.kt.template` envolve o `WebChromeClient` do wry após `webView.post` (guarda API >= 26). `FullscreenChromeClient` trata `onShowCustomView` (2-arg e 3-arg deprecated) e `onHideCustomView` com view fullscreen preta, `WindowInsetsControllerCompat` imersivo (`BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE`) e restauração no exit; back só intercepta com fullscreen ativo. Demais callbacks delegados ao cliente wry (permissão, JS dialogs, geolocalização, file chooser, console, título, poster). `client/scripts/android-verify.sh` passou a exigir marcadores de fullscreen no template e no dex. Prova: `bash -n client/scripts/android-verify.sh` OK; `android-build.sh init/build` (`ANIDECK_URL=http://anideck.ravipc-cachy.local/`) gerou APK universal debug `app-universal-debug.apk` (256.687.446 B); `android-verify.sh <apk>` PASS e `android-verify.sh` (gen) PASS.
- **A3 gates:** `pnpm -s format:check` OK; `git diff --check` OK; `pnpm -s quality --update --force` (baseline atualizado só para `TvPlayFullscreen.tsx` e `TvPlayPage.tsx` pelo delta da feature, sem clone novo); `node scripts/gate.sh` => `GATE: PASS` (8/10 steps verdes: lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test; player-contract/visual pulados).
- **A4 visual/guidelines:** prints no workspace `/home/ravi/projects/AniDeck/fullscreen-visible-desktop.png`, `/home/ravi/projects/AniDeck/fullscreen-idle-desktop.png`, `/home/ravi/projects/AniDeck/fullscreen-visible-mobile.png`, `/home/ravi/projects/AniDeck/fullscreen-idle-mobile.png` (harness com classes reais do player/botão). `web-design-guidelines` carregada: botão nativo, `aria-label`/`title` dinâmicos, SVG `aria-hidden`, `:focus-visible`, alvo 44px, safe-area, sem `transition: all`, `prefers-reduced-motion`, `touch-action: manipulation`, tokens `--tv-*`.
- **A5 review:** reviewer read-only `ses_d481c80d9ffeBUJNQupR0BXEZ8` (spec 85 A1-A6). Bloqueante apontado: overload 3-arg de `onShowCustomView` ausente — corrigido no template + marcador no verify. Risco a11y menor (foco durante fade) mitigado com `aria-hidden`/`tabIndex=-1` no idle; teste atualizado.
- **A6 docs:** `README.md` e `docs/runbook.md` registram o botão host no `/play` e o wrapper Android. Sem push/merge/deploy/tag. Limitações: fullscreen Android não validado em aparelho real/KVM aqui (prova por build+marcadores+revisão de fluxo); API 24-25 sem getter de `WebChromeClient` fica sem fullscreen nativo (declarado).
