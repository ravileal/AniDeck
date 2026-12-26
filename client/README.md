# AniDeck — client Tauri 2 (Linux desktop + Android)

Shell fino em Tauri 2 para Linux desktop: uma janela WebKitGTK que carrega a URL do servidor
AniDeck remoto. Não tem front próprio, não reescreve a UI e não embute API offline; o bundle
`@ravileal/liveplay-player` e o HLS continuam vindo do servidor AniDeck. Alvos: Linux desktop (`.deb` e AppImage) e Android (seção no fim deste documento).

```
client/
  package.json              # @tauri-apps/cli 2.13.1 (devDependency pinada)
  src-tauri/
    Cargo.toml              # tauri 2.13.1, tauri-build 2.8.1
    tauri.conf.json         # bundle deb + appimage, ícones, frontendDist de fallback
    src/lib.rs              # run() da janela + mobile_entry_point (Android)
    src/main.rs             # chama anideck_lib::run()
    src/url_config.rs       # resolução/validação da URL (com testes)
    icons/                  # PNGs RGBA derivados do ícone do webos
  web/index.html            # página de fallback embutida (não é o app)
  scripts/smoke.sh          # smoke real sob xvfb-run (HTTP + screenshot)
  scripts/build-linux.sh    # build Linux (deb + AppImage com GStreamer mínimo)
  scripts/gstreamer-plugins.list  # lista única dos plugins embutidos no AppImage
  scripts/appimage-hls-smoke.sh   # prova HLS/MSE no AppImage sem plugins do host
```

## URL do servidor (runtime, sem segredo)

Precedência:

1. variável de ambiente `ANIDECK_URL`;
2. arquivo `~/.config/anideck/desktop.json` (ou `$XDG_CONFIG_HOME/anideck/desktop.json`):

   ```json
   { "url": "http://192.168.1.12:8482/" }
   ```

3. `ANIDECK_URL` de build (capturada na compilação via `option_env!`, para Android, onde env de
   runtime e `desktop.json` não existem; ex.: `ANIDECK_URL=http://192.168.1.12/ bash
   client/scripts/android-build.sh build`);
4. default `http://192.168.1.12:8482/` (mesmo host do `webos/config.js`).

A rota default é `/`, que hoje é a shelf do modo TV (spec 55); `/tv` redireciona para `/`. A URL
aceita path/query (ex.: `http://host:8482/play`). Só `http`/`https` com host e sem credenciais
embutidas (`user:pass@`) são aceitos; valor inválido emite aviso no stderr e cai no default (se
`ANIDECK_URL` existir e for inválida, não cai no arquivo). Nenhum token/segredo é embutido.

No host atual, o AniDeck de produção responde em `http://192.168.1.12/` (nginx na porta 80; `/health`
ok, `/` serve o app web), enquanto `http://192.168.1.12:8482/` recusa conexão. O default do shell
continua `http://192.168.1.12:8482/`; o APK debug da release `client-v0.1.0` foi compilado com
`ANIDECK_URL=http://192.168.1.12/` embutido nas duas ABIs. O APK debug da release `client-v0.1.1`
(spec 77) foi compilado com `ANIDECK_URL=http://anideck.ravipc-cachy.local/` (nome avahi da LAN que
resolve para `192.168.1.12`; `/health` 200) e embute os ícones oficiais do AniDeck (seção Android).
O APK debug da release `client-v0.1.2` (spec 78) mantém a URL DNS local e corrige o ícone adaptativo
(fundo `#0B1422` + `roundIcon`) e a permissão de rede local em runtime (`ACCESS_LOCAL_NETWORK`).

```bash
# rodar apontando para outro servidor sem recompilar
ANIDECK_URL=http://192.168.1.12:8482/ /var/tmp/cargo-target/release/anideck-desktop
```

## Pré-requisitos (Linux)

Ambiente medido: CachyOS (Arch-based), Node 26.13.1, Rust 1.101.0 (rustup minimal em `~/.cargo` e
`~/.rustup`), Tauri CLI 2.13.1 via npm. Bibliotecas de sistema: `webkit2gtk-4.1`, `libsoup3`,
`gtk3`, `librsvg`, `openssl`, `base-devel` (gcc/make/pkg-config).

Para o build do AppImage com GStreamer embutido (spec 75) o host precisa dos **plugins** GStreamer
e de `patchelf` (o bundler do Tauri usa o plugin `linuxdeploy-plugin-gstreamer`). Pacotes usados
neste host (Arch/CachyOS, GStreamer 1.28.10-2, `patchelf` 0.19.3-1.1):

```bash
sudo pacman -S gstreamer gst-plugins-base gst-plugins-good gst-plugins-bad \
  gst-plugins-ugly patchelf
# Debian/Ubuntu equivalentes:
# sudo apt install gstreamer1.0-plugins-base gstreamer1.0-plugins-good \
#   gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly patchelf
```

O AppImage final **não** depende desses plugins no host de destino: o build copia o subconjunto
de `scripts/gstreamer-plugins.list` + `gst-plugin-scanner` para dentro do AppDir. O `.deb` e o
binário cru continuam usando o GStreamer do sistema (o `.deb` não declara os plugins além de
`libwebkit2gtk-4.1-0`/`libgtk-3-0`).

## Build

```bash
cd client
npm ci                   # instala @tauri-apps/cli 2.13.1 em client/node_modules
npm run build            # scripts/build-linux.sh -> binário release + .deb + AppImage
npm run build:appimage   # só o AppImage (mesmo staging GStreamer)
npm run build:deb        # só o .deb (usa GStreamer do host em runtime)
npm run test:url         # cargo test do resolvedor de URL (12 testes)
```

`npm run build` chama `scripts/build-linux.sh`, que lê `scripts/gstreamer-plugins.list`, valida
`patchelf` e os plugins/scanner do host, monta o staging em
`${XDG_CACHE_HOME:-$HOME/.cache}/anideck-gstreamer-bundle` (fora do repo), exporta
`GSTREAMER_PLUGINS_DIR`/`GSTREAMER_HELPERS_DIR` e roda `tauri build` com
`bundle.linux.appimage.bundleMediaFramework: true`. Overrides: `ANIDECK_GST_STAGE`,
`ANIDECK_GST_PLUGINS_DIR`, `ANIDECK_GST_HELPERS_DIR`. Se faltar plugin, o script falha indicando o
pacote do host.

O `~/.cargo/config.toml` deste host redireciona o `target-dir` para `/var/tmp/cargo-target`; por
isso os artefatos aparecem lá, não em `client/src-tauri/target/`. Saída medida (spec 75):

| artefato | caminho | tamanho |
| --- | --- | --- |
| binário release | `/var/tmp/cargo-target/release/anideck-desktop` | 10,75 MiB (11.275.616 B) |
| `.deb` | `/var/tmp/cargo-target/release/bundle/deb/AniDeck_0.1.0_amd64.deb` | 2,98 MiB (3.122.896 B) |
| AppImage | `/var/tmp/cargo-target/release/bundle/appimage/AniDeck_0.1.0_amd64.AppImage` | 115,23 MiB (120.822.264 B) |

Os números da tabela foram medidos na versão 0.1.0 (spec 75). A partir da spec 77 o client está
em 0.1.1 (`package.json`, `tauri.conf.json`, `Cargo.toml`), então um build novo gera
`AniDeck_0.1.1_amd64.*` (os artefatos 0.1.1 não foram rebuildados nesta frente).

O AppImage anterior (sem plugins) tinha 108,17 MiB (113.420.792 B); o custo medido do GStreamer
mínimo é **+7,06 MiB** (7.401.472 B). Build completo medido: 105 s (58,42 s de compilação Rust
release). O `.deb` instala `/usr/bin/anideck-desktop`, ícones hicolor, `AniDeck.desktop` e
`/usr/lib/AniDeck/gstreamer-1.0/libgsttauriasset.so`, e declara
`Depends: libwebkit2gtk-4.1-0, libgtk-3-0`. O pacote não foi instalado no sistema. Uma cópia
ignorada pelo git do binário e dos dois pacotes do último build fica em `client/dist/`.

### GStreamer embutido no AppImage

São **19 plugins** da lista `scripts/gstreamer-plugins.list`: no staging antes do
`linuxdeploy`/`patchelf` somam **3.193.320 B**; no AppDir final, após `patchelf`, somam
**3.638.803 B**. Com o `libgsttauriasset.so` (208.129 B) que o Tauri adiciona são **20 `.so`
= 3.846.932 B** em `usr/lib/gstreamer-1.0/`. Em `usr/lib/gstreamer1.0/gstreamer-1.0/` ficam
`gst-plugin-scanner` (19.609 B) + `gst-ptp-helper` (514.057 B) = **533.666 B** (no staging os
2 helpers somam 521.928 B antes do `patchelf`):

- **gstreamer (core):** `coreelements` (`appsink`/`appsrc`/`fakesink`/`typefind`), `playback`
  (`playbin`/`uridecodebin`), `typefindfunctions`.
- **gst-plugins-base:** `app`, `audioconvert`, `audioresample`, `videoconvertscale`, `alsa`,
  `subparse`.
- **gst-plugins-good:** `autodetect` (`autoaudiosink`/`autovideosink`), `isomp4` (`qtdemux`),
  `audioparsers` (`aacparse`), `pulseaudio`, `audiofx` (`scaletempo`), `volume`.
- **gst-plugins-bad:** `videoparsersbad` (`h264parse`), `openh264` (`openh264dec`), `subenc`
  (`webvttenc`).
- **gst-plugins-ugly:** `faad` (`faad`, decoder AAC).

Fora da lista ficam `libgstlibav.so` (stack FFmpeg ~35 MB) e o resto do diretório do host (200
arquivos); o decode H.264/AAC usa `openh264dec`/`faad`. O `linuxdeploy` embute também as libs de
suporte novas (`libgstcodecparsers`, `libgstriff`, `libgstrtp`, `libopenh264`, `libfaad`,
`libpulse`/`libpulsecommon`, `libopus`, `libsndfile`, `libFLAC`, etc.). Libs base do sistema
seguem o excludelist do `linuxdeploy` e continuam no host (glibc, `libX11`/xcb, `libdrm`,
`libasound`, `libstdc++`), como no AppImage anterior. O hook
`apprun-hooks/linuxdeploy-plugin-gstreamer.sh` aponta `GST_PLUGIN_SYSTEM_PATH_1_0`,
`GST_PLUGIN_PATH_1_0`, `GST_PLUGIN_SCANNER_1_0`, `GST_PTP_HELPER_1_0` e
`GST_REGISTRY_REUSE_PLUGIN_SCANNER=no` para dentro do AppDir; o `AppRun` do linuxdeploy os
sourceia antes do `AppRun.wrapped`.

## Smoke real

```bash
cd client
SMOKE_OUT=/tmp/opencode/anideck-smoke.png bash scripts/smoke.sh
```

O script sobe um servidor HTTP local com uma página marcadora (`#123456`), roda o binário release
sob `xvfb-run` com `ANIDECK_URL` apontando para ela, exige o GET no log do servidor com UA WebKit,
tira screenshot do X virtual (`import`) e confere o pixel de fundo (`magick`). Depende de
`xvfb-run`, `python3` e ImageMagick (`import`, `magick`). Saída medida: exit 0, GET
`/smoke.html` com UA `AppleWebKit/605.1.15`, screenshot `1400x900`, pixel `#123456`. O AppImage
também passou o mesmo smoke com `APPIMAGE_EXTRACT_AND_RUN=1` (sem FUSE neste host).

### Smoke HLS/MSE do AppImage (spec 75)

```bash
cd client
ANIDECK_APPIMAGE=dist/AniDeck_0.1.1_amd64.AppImage \
  HLS_SMOKE_OUT=/tmp/opencode/anideck-hls-smoke bash scripts/appimage-hls-smoke.sh
# binário cru / .deb: usa os plugins do host (precisa de gst-plugins-good etc.)
ANIDECK_BIN=dist/anideck-desktop ANIDECK_HLS_NEUTRALIZE=0 \
  HLS_SMOKE_OUT=/tmp/opencode/anideck-hls-raw bash scripts/appimage-hls-smoke.sh
```

`appimage-hls-smoke.sh` gera um HLS fMP4 local com `ffmpeg` (H.264 High/AAC 48 kHz, 4 s,
`testsrc2`), serve uma página de probe e roda o alvo sob `xvfb-run` com
`GST_PLUGIN_SYSTEM_PATH_1_0=/nonexistent`, `GST_PLUGIN_PATH=/nonexistent`,
`GST_PLUGIN_SCANNER_1_0=/nonexistent` etc. Quando `unshare -rm true` funciona (default
`ANIDECK_HLS_NEUTRALIZE=1`), monta um `tmpfs` vazio sobre cada diretório de plugins existente do
host dentro do namespace do filho (inclui multiarch `/usr/lib/*-linux-gnu*/gstreamer-1.0` e
`gstreamer1.0`), então os plugins do host ficam invisíveis. O log/relatório diferencia
`hide_host=1 (unshare -rm ativo)` de `hide_host=0 (unshare -rm indisponível; somente env)`.
Exige:
`MediaSource.isTypeSupported('video/mp4;codecs="avc1.42E01E"')` / `avc1.64001f` /
`audio/mp4;codecs="mp4a.40.2"` = true, `Hls.isSupported()` = true (mesmo predicado do hls.js
1.7.4 do liveplay), append real de `init.mp4` + segmentos `.m4s` em `SourceBuffer`, `play()`
resolvido, `currentTime` avançando, `readyState >= 2`, sem `GStreamer element ... not found` nem
crash/assertion no log. Artefatos em `HLS_SMOKE_OUT`: `result.json` (POST da página), `app.log`,
`access.log`, `isolation.log` e `screenshot.png`. Depende de `xvfb-run`, `python3`, `ffmpeg` com `libx264`+`aac`,
ImageMagick (`import`/`magick`) e, opcionalmente, `unshare` de user namespace. O AppImage
com FUSE bloqueado usa `APPIMAGE_EXTRACT_AND_RUN=1` por padrão. A prova medida do AppImage novo
com plugins do host neutralizados passou (exit 0); o AppImage anterior falha com
`GStreamer element appsink not found`; binário cru e `.deb` extraído passam no host com
`gst-plugins-good` instalado e falham quando os plugins do host são escondidos. Rodar o binário
cru com `ANIDECK_HLS_NEUTRALIZE=1` falha (depende dos plugins do host).

## Linux — não coberto / riscos

- **HLS/player validado por probe local, não pelo player de produção**: a prova de HLS/MSE usa
  HLS fMP4 gerado por ffmpeg, `MediaSource` do WebKitGTK e o mesmo predicado `Hls.isSupported()`
  do hls.js 1.7.4; o player real (`/player`) não foi acionado contra produção para não gravar
  progresso nem baixar torrents. Fluxos de UI do liveplay, tradução e legendas não foram
  exercitados ponta a ponta.
- **GStreamer no `.deb`/binário cru**: dependem dos plugins do host (o `.deb` não os declara além
  de `libwebkit2gtk-4.1-0`/`libgtk-3-0`; em host sem `gst-plugins-good` o HLS falha). O AppImage
  embute o conjunto mínimo de 19 plugins + scanner e não usa plugins do host; libs base do sistema
  (`glibc`, X11/xcb, `libdrm`, `libasound`, etc.) continuam vindo do host.
- **Assinatura/empacotamento**: sem assinatura, sem repositório apt, sem auto-update; AppImage
  grande (~115 MiB) por embutir bibliotecas; em sistemas sem FUSE pode exigir
  `APPIMAGE_EXTRACT_AND_RUN=1`.
- **Escopo**: sem IPC/Tauri JS API exposta à página remota, sem front offline, sem Android.

# ----------------------------------------------------------------

# Android

Shell Tauri 2 fino que carrega a URL do servidor AniDeck na WebView; o servidor HLS/liveplay continua remoto. Setup reproduzível (spec 73): scripts de toolchain/AVD/emulador e build helper.

## Pré-requisitos (Android)

- Host x86_64 (este host roda sem KVM: emulador usa TCG `-accel off` + `ANDROID_I_WANT_MY_TCG=yes` e GPU `swiftshader_indirect`/`swangle`).
- `client/` com `npm ci` feito (instala `@tauri-apps/cli` pinada na spec 72).
- ImageMagick (`magick`) para o adaptive foreground Android derivado da arte oficial (spec 77).
- Rust/rustup em `~/.cargo`/`~/.rustup` (os scripts colocam `~/.cargo/bin` no `PATH`).
- SDK Android, NDK, JDK 17–21, licenças e alvos Rust Android: `android-setup.sh install` resolve
  em `$HOME/Android/Sdk` (ou `ANDROID_HOME`/`ANDROID_SDK_ROOT` se definidos), sem `sudo`.
- Se o host só tiver JDK incompatível (aqui o default é 27 e o `java-21-openjdk` do sistema é só
  JRE, sem `javac`), o script aceita um JDK 17–21 completo em `JAVA_HOME`,
  `~/.local/share/jdk21` (Temurin local deste host), `/usr/lib/jvm` ou baixa Temurin 17 local em
  `~/.local/share/anideck-android/jdk-17`.

Versões padrão (override por env, ver `android-env.sh`): API 35, build-tools 35.0.1, NDK
27.3.13750724, system image `system-images;android-35;default;x86_64`, alvos Rust
`aarch64-linux-android` + `x86_64-linux-android`.

## Android — subcomandos

```bash
bash client/scripts/android-setup.sh status          # local, sem rede: SDK/JDK/Rust/KVM/AVD
bash client/scripts/android-setup.sh install         # idempotente: SDK, licenças, pacotes, JDK, Rust
bash client/scripts/android-setup.sh jdk             # só garante JDK 17-21
bash client/scripts/android-setup.sh rust            # só alvos Rust Android
bash client/scripts/android-setup.sh avd-create      # AVD headless anideck35 (pixel_6)
bash client/scripts/android-setup.sh emulator-start  # sobe headless e espera boot (timeout 900s)
bash client/scripts/android-setup.sh emulator-stop   # derruba só o AVD iniciado pelo script

cd client && npm ci                                   # instala @tauri-apps/cli
bash client/scripts/android-build.sh init            # tauri android init + ícones + MainActivity/manifest (idempotente)
bash client/scripts/android-icons.sh                 # regera ícones desktop + launcher de app-icon-512.png
bash client/scripts/android-patch.sh --android       # reaplica MainActivity.kt/manifest em gen/android (idempotente)
bash client/scripts/android-verify.sh                # verifica gen/android ou um APK (spec 78; falha no 0.1.1)
bash client/scripts/android-build.sh build           # debug APK universal arm64-v8a + x86_64
bash client/scripts/android-build.sh apk             # lista APK(s) gerado(s) e tamanho
bash client/scripts/android-build.sh install         # adb -s <serial> install -r <último APK>
bash client/scripts/android-build.sh launch          # am start do com.ravileal.anideck
```

O build usa `tauri android build --debug --apk --target aarch64 x86_64`: um APK debug universal
com `lib/arm64-v8a` (celular) e `lib/x86_64` (emulador). Flags/versões de cada build ficam em
`~/.cache/anideck-android/build-env.log` (sem segredo). Log e pid do emulador ficam no mesmo
diretório; `gen/android/app/build/` e `target/` não são commitados.

### Ícone oficial (spec 77, corrigido na 0.1.2 pela spec 78)

A fonte única é `apps/web/public/brand/app-icon-512.png`. `client/scripts/android-icons.sh` roda
`tauri icon` nessa arte e sincroniza (1) os ícones desktop versionados
`client/src-tauri/icons/{32x32,128x128,128x128@2x,icon}.png` e (2) o launcher Android em
`client/src-tauri/gen/android/app/src/main/res`: `mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher{,_round,_foreground}.png`,
`mipmap-anydpi-v26/ic_launcher.xml` e `ic_launcher_round.xml` adaptativos e
`values/ic_launcher_background.xml` com a cor derivada do canto da arte (`#0B1422`), nunca o
branco default do `tauri icon` (que a 0.1.1 embutiu por engano). O `tauri android init` gera
`gen/android` com o logo default do Tauri; por isso `android-build.sh` chama ícones **e**
`android-patch.sh` depois do `init` e antes de todo `build` (e também quando `init` pula por
`gen/android` já existir). O foreground adaptativo é reduzido para 62% no centro do canvas 108dp
(`ANIDECK_ADAPTIVE_FG_SCALE` sobrescreve) sobre o azul-marinho da própria arte, porque o mask
Android corta a camada para os ~66dp internos; sem isso o logo ficaria cortado nas bordas. O
manifesto ganha `android:roundIcon="@mipmap/ic_launcher_round"`; `android-verify.sh` confere
fundo `#0B1422`, os dois XMLs adaptativos e os 15 PNGs. O script é idempotente e `gen/android/` é
ignorado pelo git; a reprodução vem da fonte, dos scripts e dos ícones desktop commitados.
Se o launcher ainda mostrar o ícone antigo/robô após instalar por cima, desinstale a versão
anterior (`adb uninstall com.ravileal.anideck`) e instale de novo, ou reinicie o launcher/limpe o
cache; gerenciadores de arquivos podem mostrar um ícone genérico para qualquer APK, independente
do ícone embutido.

### Permissão de rede local em runtime (spec 78)

No Android 17 (API 37) o acesso à rede local é protegido pela permissão perigosa
`android.permission.ACCESS_LOCAL_NETWORK` (grupo Dispositivos próximos); o Android 16 atualizado
com app `targetSdk 37` pode expor a mesma regra. A WebView herda o estado do app, então sem a
permissão a URL local falha com `ERR_LOCAL_NETWORK_PERMISSION_MISSING` mesmo sendo IP privado
(`192.168.1.12`) ou `.local`. `client/android/MainActivity.kt.template` (instalado por
`android-patch.sh` e declarado no manifesto) detecta suporte via `SDK_INT >= 37` ou
`PackageManager`, pede a permissão na abertura, recarrega a URL ao conceder (inclusive ao voltar
de Configurações) e, se negada, mostra um diálogo com **Abrir configurações**, **Tentar
novamente** e **Fechar**. Em APIs antigas o acesso local segue implícito via `INTERNET` e nada é
pedido. Se negar, conceda manualmente em **Configurações > Apps > AniDeck > Permissões >
Dispositivos próximos (rede local)**; com USB/depuração também funciona
`adb shell pm grant com.ravileal.anideck android.permission.ACCESS_LOCAL_NETWORK`.

## Android — emulador e rede

- O AVD é headless (`-no-window -no-audio -no-boot-anim -no-snapshot -gpu
  swiftshader_indirect`); sem KVM grava `-accel off` com `ANDROID_I_WANT_MY_TCG=yes` (exigido
  pelo emulator 37+) e o boot pode levar vários minutos. Para usar um AVD já existente:
  `ANIDECK_ANDROID_AVD=anideck_nodev_api35 bash client/scripts/android-setup.sh emulator-start`.
- O emulador enxerga o host em `10.0.2.2`; alternativamente `adb reverse tcp:8482 tcp:8482`
  mapeia `127.0.0.1:8482` do emulador para o host.
- Descubra o IP do host na LAN sem gravar nada no repo:
  `ip -4 route get 1.1.1.1 | awk '{print $7; exit}'` (ou `hostname -I`).
  O AniDeck de produção neste host responde em `http://192.168.1.12/` (nginx na porta 80); a
  porta `8482` referida pelo `webos/config.js` e pelo default do shell não está ouvindo aqui. O
  sandbox de dev/teste usa a porta `8481` do loopback.
- O shell resolve `ANIDECK_URL` (runtime) > `~/.config/anideck/desktop.json` > `ANIDECK_URL` de
  build (`option_env!`) > default `http://192.168.1.12:8482/`. No Android o override de build é a
  fonte de URL: compile com `ANIDECK_URL=http://anideck.ravipc-cachy.local/` (DNS local da LAN,
  usado na release `client-v0.1.1`), `ANIDECK_URL=http://192.168.1.12/` (IP direto de produção
  neste host), `ANIDECK_URL=http://10.0.2.2/` (host pelo emulador) ou omita para o default de LAN.
  A URL fica embutida no APK; para trocar, recompile.
- **Nunca** grave token, senha ou segredo no repo, no `desktop.json` versionado ou no APK; se o
  servidor exigir credencial, injete em runtime fora do repositório.

## Android — instalar no emulador ou no celular

```bash
# emulador (depois de emulator-start)
adb devices                       # deve listar emulator-5554 device
adb install -r client/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
# ou: bash client/scripts/android-build.sh install
adb shell am start -n com.ravileal.anideck/.MainActivity   # ou: android-build.sh launch

# celular Android arm64 com depuração USB ligada
adb devices
adb uninstall com.ravileal.anideck              # se tinha 0.1.1/0.1.0 e o ícone ficou em cache
adb install -r AniDeck-0.1.2-android-debug.apk   # asset da release client-v0.1.2
```

O asset atual é `AniDeck-0.1.2-android-debug.apk` (APK universal debug `arm64-v8a` + `x86_64`,
256.671.062 B, sha256 `ffaa875141833bd18fea9c3d7748e57d35188381f04c4a70897d510cfe11df40`, ícone
adaptativo oficial com fundo `#0B1422` + `roundIcon`, permissão `ACCESS_LOCAL_NETWORK` pedida em
runtime, URL `http://anideck.ravipc-cachy.local/` embutida; exige o DNS local da LAN e HTTP
cleartext habilitado só no build debug) e `AniDeck-0.1.2-android-debug.apk.sha256`; a release é
`https://github.com/ravileal/AniDeck/releases/tag/client-v0.1.2` (prerelease). A release
`client-v0.1.1` continua com `AniDeck-0.1.1-android-debug.apk` (mesma URL DNS local, ícone com
fundo branco e sem pedido de permissão em runtime); `client-v0.1.0` continua com
`AniDeck-0.1.0-android-debug.apk` (URL `http://192.168.1.12/`, ícone default do Tauri).

Ao terminar os testes: `bash client/scripts/android-setup.sh emulator-stop` e confira
`pgrep -af qemu-system` vazio. Não deixe emulador rodando.

## Android — avisos (HTTP LAN, clipboard, HLS)

- **HTTP cleartext:** Android 9+ bloqueia HTTP por padrão. O template gerado pelo Tauri 2.13.1
  já traz `android:usesCleartextTraffic="${usesCleartextTraffic}"` com placeholder `true` só no
  build `debug` e `false` no `release` (`gen/android/app/build.gradle.kts`). Para release, use
  `https` ou um `network_security_config` restrito; nunca deixe cleartext em release.
- **Clipboard:** `navigator.clipboard` só existe em contexto seguro (`https` ou `localhost`);
  em `http://<ip-lan>` a WebView nega e o fallback de cópia do app web (spec 59) é o caminho.
- **HLS/codecs:** o WebView Android (Chromium) usa MSE; H.264/AAC tendem a funcionar, HEVC e
  legendas/live cues variam por aparelho/imagem. Validar playback e cópia no emulador/celular.
- **Emulador sem KVM (TCG):** o WebView 124 do AVD x86_64 API 35 crasha o renderer com `SIGTRAP`
  em `libwebviewchromium.so+0x17971cc` (verificação de checksum do snapshot V8 sob TCG), de forma
  determinística em `swiftshader_indirect`/`swangle`, 2/4 cores e com `--no-sandbox`,
  `--disable-features=AndroidSurfaceControl,WebViewSurfaceControl` ou
  `--js-flags=--no-verify-snapshot-checksum`. O app instala, abre (`pid`/`topResumed`) e a WebView
  faz o GET HTTP na URL (200), mas a tela fica branca e o renderer/app morrem ~40–60 s depois;
  prova visual/HLS precisa de emulador com KVM ou celular real. Detalhes e logs na spec 73.
- **Assinatura:** debug usa a keystore de debug do Gradle (`~/.android/debug.keystore`); release
  exige keystore própria fora do repo (fora do escopo).
- **Validação no aparelho (0.1.2):** a release `client-v0.1.2` foi provada por conteúdo do APK
  (manifest com `ACCESS_LOCAL_NETWORK` e `roundIcon`, dex com o fluxo runtime de request/reload,
  fundo adaptativo `#0B1422`, XMLs round/launcher, URL embutida nas duas ABIs, ABIs/versão) e
  `android-verify.sh` falha no APK 0.1.1 e passa no 0.1.2; o diálogo de permissão, o reload em
  tela e o ícone no launcher real ainda dependem de validação no celular do operador (limitação
  TCG/WebView da spec 73; emulador não foi iniciado). O nome `anideck.ravipc-cachy.local` precisa
  resolver para o host na rede do aparelho; sem esse DNS o shell cai na tela de erro/reload da
  WebView. HLS/player, clipboard e screenshot visual seguem não validados em aparelho real.
