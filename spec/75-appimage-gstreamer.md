Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 75 — AppImage Linux autocontido para HLS/MSE (plugins GStreamer + scanner)

## Objetivo

O AppImage do client Linux (`AniDeck_0.1.0_amd64.AppImage`) deve reproduzir HLS fMP4
(H.264/AAC via MSE do WebKitGTK) em qualquer Linux, sem depender dos plugins GStreamer do host.
O `.deb` e o binário cru continuam usando o GStreamer do sistema; o AppImage passa a embutir o
conjunto mínimo de plugins + `gst-plugin-scanner` e a configuração do `AppRun` coerente.

## Causa raiz (medida — `/tmp/opencode/hls-diag/report.md`)

- O AppDir gerado pelo Tauri 2.13.1 embute as **libs** GStreamer do WebKitGTK
  (`usr/lib/libgstreamer-1.0.so.0`, `libgstapp/base/video/audio/gl/...`, versão 1.28.9) mas
  **zero** plugins em `usr/lib/gstreamer-1.0/` e nenhum `gst-plugin-scanner`.
- O `AppRun.wrapped` (AppRun.c do AppImageKit baixado pelo Tauri) força
  `GST_PLUGIN_SYSTEM_PATH_1_0=$APPDIR/usr/lib/gstreamer-1.0:` (e por bug do upstream usa o valor
  antigo de `QT_PLUGIN_PATH` no sufixo), descartando o ambiente externo; sem plugins o WebKit
  registra `GStreamer element appsink not found` e `MediaSource.isTypeSupported(...)` vira `false`
  para tudo → `Hls.isSupported()` false → mensagem
  «HLS não é suportado neste navegador — usando o fluxo direto».
- No host, faltava `gst-plugins-good` (`qtdemux`, `aacparse`, `autoaudiosink`); o binário cru
  passava no `isTypeSupported` mas o playback real falhava por `autoaudiosink not found`.
- O Tauri 2.13.1 tem o caminho oficial `bundle.linux.appimage.bundleMediaFramework: true`, que
  chama o plugin interno `linuxdeploy-plugin-gstreamer.sh` (copia plugins/helpers, roda
  `linuxdeploy --appdir`, faz `patchelf` e instala o hook
  `apprun-hooks/linuxdeploy-plugin-gstreamer.sh` com `GST_PLUGIN_PATH_1_0`,
  `GST_PLUGIN_SCANNER_1_0`, `GST_REGISTRY_REUSE_PLUGIN_SCANNER=no`, etc.). O script copia todos
  os plugins do diretório do host; para ficar enxuto, o build passa `GSTREAMER_PLUGINS_DIR` e
  `GSTREAMER_HELPERS_DIR` apontando para um staging curado pelo repo.

## Decisão de empacotamento

- `client/src-tauri/tauri.conf.json`: `bundle.linux.appimage.bundleMediaFramework = true`.
- `client/scripts/gstreamer-plugins.list` (dono único da lista mínima): plugins GStreamer
  necessários para o pipeline MSE/HLS fMP4 do WebKitGTK (core/app/playback/typefind, demuxer
  isomp4, parsers AAC/H.264, decoders OpenH264/FAAD, converters/resample, sinks de áudio
  PulseAudio/ALSA, detecção automática). Sem `libgstlibav.so` (stack FFmpeg ~35 MB) — decode via
  `openh264dec` + `faad`; se o playback real provar que falta algo, o item entra na lista com
  motivo medido.
- `client/scripts/build-linux.sh`: build reprodutível chamado pelo `npm run build`; valida os
  plugins no host, monta staging em `$XDG_CACHE_HOME/anideck-gstreamer-bundle/` (fora do repo),
  exporta `GSTREAMER_PLUGINS_DIR`/`GSTREAMER_HELPERS_DIR` e roda `tauri build` (deb + AppImage).
  Se faltar plugin/pacote, falha com mensagem clara citando o pacote do host.
- `client/scripts/appimage-hls-smoke.sh`: smoke reproduzível que roda o AppImage sob `xvfb-run`
  com os plugins do host neutralizados (`GST_PLUGIN_SYSTEM_PATH_1_0=/nonexistent`,
  `GST_PLUGIN_PATH=/nonexistent`, `GST_PLUGIN_SCANNER_1_0=/nonexistent`, `GST_REGISTRY` novo; e,
  quando disponível, `unshare -rm` com tmpfs vazio sobre os diretórios de plugins do host), serve página local que mede
  `MediaSource.isTypeSupported` para `avc1.42E01E`/`avc1.64001f`/`mp4a.40.2`,
  `Hls.isSupported()` (lógica idêntica ao hls.js 1.7.4) e playback MSE real de HLS fMP4 gerado
  por ffmpeg (POST do resultado para o servidor local + log + screenshot).
- `client/scripts/smoke.sh` permanece para o binário cru; `client/README.md` documenta o
  pré-requisito do host no build e o smoke HLS.
- `TODO.md`: plano/status/evidências.

## Não-objetivos

- Android, Windows/macOS, auto-update, assinatura.
- Embedar o stack FFmpeg do GStreamer ou o diretório inteiro de plugins (~200 `.so`).
- Mudar o front/player, API, AniDeck de produção, sandbox, nginx, workflows ou services.
- Instalar `gstreamer`/plugins no host de destino: o AppImage não pode depender deles.

## Owner paths (só estes)

- `client/**`
- `spec/75-appimage-gstreamer.md`
- `TODO.md`

## Ban-list (não tocar)

- `scripts/events.json`, `provision.yaml`, `VERSION`, `.github/`, `nginx/nginx.conf`, `webos/`
- `apps/**`, `packages/**`, `infra/**`, `scripts/**`
- Outras worktrees/repos; `main` local (commits só na branch `feat/appimage-gstreamer-bundle`)

## Critério de aceite

- **A1 bundle:** `cd client && npm run build` (script do repo) gera AppImage com
  `usr/lib/gstreamer-1.0/*.so` (somente o conjunto mínimo) e o `gst-plugin-scanner` no caminho
  que o hook aponta; config `bundleMediaFramework` habilitada; tamanho extra medido e lista de
  plugins documentada.
- **A2 deps:** cada plugin embutido e o scanner resolvem suas libs GStreamer/GLib/codecs/Pulse
  dentro do AppDir (medido com `ldd`/`patchelf`), incluindo libs de suporte que o AppDir ainda
  não tinha (codecparsers, riff, rtp, openh264, faad, pulse etc.); libs base do sistema
  (glibc, X11/xcb, drm, `libasound`, libstdc++) podem ficar no host como no AppImage anterior.
- **A3 prova HLS:** `client/scripts/appimage-hls-smoke.sh` com caminho de plugins do host
  neutralizado → exit 0 com `isTypeSupported('video/mp4;codecs="avc1.42E01E"')` true,
  `avc1.64001f` true, `audio/mp4;codecs="mp4a.40.2"` true, `Hls.isSupported()` true, playback
  MSE de HLS fMP4 real com `currentTime` avançando e `readyState >= 2`, sem `appsink not found`
  nem crash do `WebKitWebProcess`; log/screenshot/JSON preservados.
- **A4 antes/depois:** o mesmo smoke no AppImage anterior (sem plugins) falha nos critérios
  HLS/playback; binário cru/`.deb` comparados no host (com `gst-plugins-good` instalado, se
  instalado, registrado com versões antes/depois).
- **A5 scripts/qualidade:** `bash -n` nos scripts novos/alterados, `npm run test:url`,
  `node scripts/gate.sh` (`GATE: PASS`), `pnpm -s format:check`, `git diff --check` limpos;
  `client/dist/` atualizado com os artefatos ignorados.
- **A6 docs/commits:** `spec/75-appimage-gstreamer.md` (Result com números medidos),
  `client/README.md` e `TODO.md` atualizados; commits locais com paths explícitos na branch
  `feat/appimage-gstreamer-bundle`; sem push/merge/deploy/tag.

## Result (executor)

Implementado na branch local `feat/appimage-gstreamer-bundle` (worktree
`/home/ravi/projects/.worktrees/anideck-appimage-gstreamer`), sem push/merge/deploy/tag.

### Empacotamento e tamanho (medido)

- Host de build: CachyOS/Arch. Antes: `gstreamer`/base/bad/ugly/libav `1.28.9-3.1`, sem
  `gst-plugins-good` e sem `patchelf`. Depois: stack `1.28.10-2`, `gst-plugins-good 1.28.10-2`,
  `patchelf 0.19.3-1.1` (log em `/tmp/opencode/appimage-gst-evidence/host-packages.log`).
- `cd client && npm run build` (chama `scripts/build-linux.sh`): **105 s** no total
  (58,42 s de compilação Rust release). Ativa
  `bundle.linux.appimage.bundleMediaFramework: true` e passa `GSTREAMER_PLUGINS_DIR`/
  `GSTREAMER_HELPERS_DIR` do staging em `~/.cache/anideck-gstreamer-bundle`.
- Artefatos medidos:
  - AppImage: **120.822.264 B = 115,23 MiB** (anterior sem plugins: 113.420.792 B = 108,17 MiB;
    custo do GStreamer mínimo **+7.401.472 B = +7,06 MiB**).
  - `.deb`: 3.122.896 B = 2,98 MiB.
  - binário release: 11.275.616 B = 10,75 MiB.
- Staging curado antes do `linuxdeploy`/`patchelf` (em `~/.cache/anideck-gstreamer-bundle`):
  19 plugins `.so` = **3.193.320 B** e 2 helpers = **521.928 B** (total 3.715.248 B).
- AppDir final (medido após `linuxdeploy` + `patchelf`): `usr/lib/gstreamer-1.0/` tem
  **20 `.so`** = **3.846.932 B**: os 19 plugins da lista somam **3.638.803 B** +
  `libgsttauriasset.so` (208.129 B), sem nenhum outro plugin do host;
  `usr/lib/gstreamer1.0/gstreamer-1.0/` tem 2 helpers = **533.666 B**
  (`gst-plugin-scanner` 19.609 B + `gst-ptp-helper` 514.057 B).
- Hook gerado em `AppDir/apprun-hooks/linuxdeploy-plugin-gstreamer.sh`: exporta
  `GST_REGISTRY_REUSE_PLUGIN_SCANNER=no`,
  `GST_PLUGIN_SYSTEM_PATH_1_0`/`GST_PLUGIN_PATH_1_0="${APPDIR}/usr/lib/gstreamer-1.0"`,
  `GST_PLUGIN_SCANNER_1_0="${APPDIR}/usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner"`,
  `GST_PTP_HELPER_1_0="${APPDIR}/usr/lib/gstreamer1.0/gstreamer-1.0/gst-ptp-helper"`. O `AppRun`
  do linuxdeploy sourceia o hook antes de executar `AppRun.wrapped`.
- Deps (`ldd` + `patchelf --print-rpath`): plugins com rpath `$ORIGIN/..:$ORIGIN`, scanner com
  `$ORIGIN/../..`; nenhuma lib GStreamer/GLib/OpenH264/FAAD/Pulse/ORC fica fora do AppDir nos 20
  `.so` + scanner + `gst-ptp-helper`. O linuxdeploy embutiu 14 libs novas de suporte
  (`libgstcodecparsers` 922.745 B, `libgstriff` 69.809 B, `libgstrtp` 206.337 B,
  `libopenh264` 1.839.337 B, `libfaad` 560.057 B, `libpulse`/`libpulsecommon`, `libopus`,
  `libsndfile`, `libFLAC`, `libmpg123`, `libmp3lame`, `libvorbisenc`, `libasyncns`). Ficam no host
  só libs base do sistema (`libc`, `libm`, `libz`, `libgcc_s`, `libstdc++`, `libdrm`,
  `libasound`, X11/xcb, `libcap`, loader), como no AppImage anterior (excludelist do linuxdeploy).

### Prova HLS/MSE (medido)

- Comando: `ANIDECK_APPIMAGE=client/dist/AniDeck_0.1.0_amd64.AppImage
  HLS_SMOKE_OUT=/tmp/opencode/appimage-gst-evidence/new-appimage-hls-smoke
  bash client/scripts/appimage-hls-smoke.sh` (neutralizado=1, `hide_host=1` via `unshare -rm`).
  **Exit 0 em 6,5 s**, artefatos preservados (`result.json`, `app.log`, `access.log`,
  `screenshot.png` 1400x900, 88.956 B).
  - `isTypeSupported`: `avc1.42E01E=true`, `avc1.64001f=true`, `mp4a.40.2=true`, combos `true`;
    `hls_isSupported=true`.
  - Playback MSE real (HLS fMP4 gerado por ffmpeg: H.264 High 640x360 + AAC 48 kHz): `sourceopen`,
    `addSourceBuffer("avc1.64001f,mp4a.40.2")`, append de `init.mp4` (1355 B), `seg0.m4s`
    (222.686 B), `seg1.m4s` (254.222 B), `endOfStream`, `play()` resolvido;
    `currentTimeFirst=0,471952`, `currentTime=1,275649` (avançou), `readyState=4`,
    `duration=4,090666`, `videoWidth=640`, `videoHeight=360`, `video.error=null`,
    `msState=ended`.
  - `app.log` sem `GStreamer element ... not found`, `GStreamer-CRITICAL`, assertion ou crash;
    `access.log` com GET de `/index.html`, `/hls/index.m3u8`, `init.mp4`, `seg0.m4s`, `seg1.m4s`
    e POST `/collect`.
- Antes/depois:
  - AppImage anterior (113.420.792 B, sem plugins), mesmo smoke neutralizado: **exit 1**
    (timeout, sem POST), `app.log` com `GStreamer element appsink not found`,
    `autoaudiosink not found` e `GLib-GObject-CRITICAL`, `access.log` só com `/index.html` e
    `/hls/index.m3u8` (evidência em `/tmp/opencode/appimage-gst-evidence/old-appimage-hls-smoke` e
    `old-smoke.exit`).
  - Binário cru no host com os pacotes novos (`ANIDECK_BIN=client/dist/anideck-desktop
    ANIDECK_HLS_NEUTRALIZE=0`): **exit 0**, flags `true`, `currentTimeFirst=0,468575`,
    `currentTime=1,272297`, `readyState=4`. Com `ANIDECK_HLS_NEUTRALIZE=1`: **exit 1**
    (`appsink not found`), provando que depende dos plugins do host.
  - `.deb` extraído (`ar x` + `data.tar.gz`) e executado em `usr/bin/anideck-desktop` com o host:
    **exit 0**, flags `true`, `currentTimeFirst=0,47206`, `currentTime=1,275752`, `readyState=4`.
- Produção real: `http://anideck.localhost/` e `/health` respondem 200 (GET read-only), mas o
  player real (`/player`) não foi acionado para não gravar progresso/logs nem baixar torrents.
  A prova cobre MSE/WebKitGTK, HLS fMP4 local e o mesmo predicado `Hls.isSupported()` do hls.js
  1.7.4; os fluxos de UI do liveplay/tradução/legendas continuam não exercitados ponta a ponta.

### Validações

- `bash -n client/scripts/build-linux.sh client/scripts/appimage-hls-smoke.sh`: OK.
- `cd client && PATH="$HOME/.cargo/bin:$PATH" npm run test:url`: 8 passed, 0 failed.
- `node scripts/gate.sh`: `GATE: PASS` (8/10 steps green; player-contract e visual/tv-nav
  pulados por ausência de player/opt-in).
- `pnpm -s format:check`: `All matched files use Prettier code style!`.
- `git diff --check`: limpo.
- `scripts/smoke.sh` no AppImage novo com `APPIMAGE_EXTRACT_AND_RUN=1`: PASS, screenshot 1400x900,
  pixel `#123456`.
- `client/dist/` atualizado com AppImage, `.deb` e binário (ignorados pelo git).

### Follow-up reviewer (commit `ae622620`)

- **P2 corrigido:** `appimage-hls-smoke.sh` agora detecta user namespace com
  `unshare -rm true` (sem caminho fixo), `isolate.sh` monta tmpfs só nos diretórios existentes
  (incluindo globs multiarch `/usr/lib/*-linux-gnu*/gstreamer-1.0` e `gstreamer1.0`) e o
  log/relatório diferencia `hide_host=1 (unshare -rm ativo)` de
  `hide_host=0 (unshare -rm indisponível; somente env)`, gravando `isolation.log` em
  `HLS_SMOKE_OUT`.
  - Smoke real no AppImage existente: exit 0, `hide_host=1 (unshare -rm ativo)`,
    `isTypeSupported` true, `currentTime` 0,470586 → 1,274257, `readyState=4`, screenshot
    1400x900; evidência `/tmp/opencode/appimage-gst-evidence/p2-real-unshare`.
  - PATH simulado: `unshare` fake que aceita `-rm true` e falha no probe antigo
    `sh -c 'mount ... /usr/lib/gstreamer-1.0'` → exit 0, `hide_host=1` (evidência
    `p2-fake-unshare-ok`); `unshare` fake que falha → exit 0, `hide_host=0 (unshare -rm
    indisponível; somente env)` (evidência `p2-fake-unshare-fail`).
- **P3 corrigido:** números de staging e AppDir separados acima e em `client/README.md`/`TODO.md`:
  staging 19 `.so` = 3.193.320 B / 2 helpers = 521.928 B; AppDir 19 `.so` = 3.638.803 B + asset
  = 3.846.932 B (20 `.so`) / 2 helpers = 533.666 B (medido com `stat` no staging e no AppDir).
- Validações do follow-up: `bash -n client/scripts/appimage-hls-smoke.sh` OK;
  `pnpm -s format:check` OK; `npm run test:url` 8 passed; `git diff --check` limpo.
