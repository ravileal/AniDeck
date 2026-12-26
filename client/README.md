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
    src/main.rs             # cria a janela com WebviewUrl::External(url)
    src/url_config.rs       # resolução/validação da URL (com testes)
    icons/                  # PNGs RGBA derivados do ícone do webos
  web/index.html            # página de fallback embutida (não é o app)
  scripts/smoke.sh          # smoke real sob xvfb-run (HTTP + screenshot)
```

## URL do servidor (runtime, sem segredo)

Precedência:

1. variável de ambiente `ANIDECK_URL`;
2. arquivo `~/.config/anideck/desktop.json` (ou `$XDG_CONFIG_HOME/anideck/desktop.json`):

   ```json
   { "url": "http://192.168.1.12:8482/" }
   ```

3. default `http://192.168.1.12:8482/` (mesmo host do `webos/config.js`).

A rota default é `/`, que hoje é a shelf do modo TV (spec 55); `/tv` redireciona para `/`. A URL
aceita path/query (ex.: `http://host:8482/play`). Só `http`/`https` com host e sem credenciais
embutidas (`user:pass@`) são aceitos; valor inválido emite aviso no stderr e cai no default (se
`ANIDECK_URL` existir e for inválida, não cai no arquivo). Nenhum token/segredo é embutido.

```bash
# rodar apontando para outro servidor sem recompilar
ANIDECK_URL=http://192.168.1.12:8482/ /var/tmp/cargo-target/release/anideck-desktop
```

## Pré-requisitos (Linux)

Ambiente medido: CachyOS (Arch-based), Node 26.13.1, Rust 1.101.0 (rustup minimal em `~/.cargo` e
`~/.rustup`), Tauri CLI 2.13.1 via npm. Bibliotecas de sistema já presentes (pacotes Arch):
`webkit2gtk-4.1`, `libsoup3`, `gtk3`, `librsvg`, `openssl`, `base-devel` (gcc/make/pkg-config).
Nenhum pacote extra foi instalado; `patchelf`/`dpkg` não foram necessários porque o bundler do
Tauri gerou o `.deb` e baixou as ferramentas do AppImage sozinho.

Em Debian/Ubuntu os nomes equivalentes são `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`,
`libsoup-3.0-dev`, `librsvg2-dev`, `libssl-dev`, `build-essential`.

## Build

```bash
cd client
npm install              # instala @tauri-apps/cli 2.13.1 em client/node_modules
npm run build            # tauri build -> binário release + .deb + AppImage
npm run build:deb        # só o .deb
npm run test:url         # cargo test do resolvedor de URL (8 testes)
```

O `~/.cargo/config.toml` deste host redireciona o `target-dir` para `/var/tmp/cargo-target`; por
isso os artefatos aparecem lá, não em `client/src-tauri/target/`. Saída medida:

| artefato | caminho | tamanho |
| --- | --- | --- |
| binário release | `/var/tmp/cargo-target/release/anideck-desktop` | 11 MB |
| `.deb` | `/var/tmp/cargo-target/release/bundle/deb/AniDeck_0.1.0_amd64.deb` | 3.0 MiB |
| AppImage | `/var/tmp/cargo-target/release/bundle/appimage/AniDeck_0.1.0_amd64.AppImage` | 109 MiB |

Build completo medido: 86 s (57,7 s de compilação Rust release; o resto é empacotamento e
download das ferramentas do AppImage na primeira vez). O `.deb` instala
`/usr/bin/anideck-desktop`, ícones hicolor e `AniDeck.desktop`, e declara
`Depends: libwebkit2gtk-4.1-0, libgtk-3-0`. O pacote não foi instalado no sistema. Uma cópia
ignorada pelo git do binário e dos dois pacotes do último build fica em `client/dist/` (o
`target/` do Cargo foi limpo depois da medição).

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

## Linux — não coberto / riscos

- **HLS/player não validado**: não havia servidor AniDeck acessível daqui
  (`http://192.168.1.12:8482/health` recusou conexão e o sandbox estava parado), então só a
  página local foi carregada. A reprodução H.264/AAC no WebKitGTK depende dos plugins GStreamer
  do sistema; o `.deb` não os declara além de `libwebkit2gtk-4.1-0`/`libgtk-3-0`.
- **Assinatura/empacotamento**: sem assinatura, sem repositório apt, sem auto-update; AppImage
  grande (~109 MiB) por embutir bibliotecas; em sistemas sem FUSE pode exigir
  `APPIMAGE_EXTRACT_AND_RUN=1`.
- **Escopo**: sem IPC/Tauri JS API exposta à página remota, sem front offline, sem Android.

# ----------------------------------------------------------------

# Android

Shell Tauri 2 fino que carrega a URL do servidor AniDeck na WebView; o servidor HLS/liveplay continua remoto. Setup reproduzível (spec 73): scripts de toolchain/AVD/emulador e build helper.

## Pré-requisitos (Android)

- Host x86_64 (este host roda sem KVM: emulador usa `-no-accel` + `swiftshader_indirect`).
- `client/` com `npm ci` feito (instala `@tauri-apps/cli` pinada na spec 72).
- Rust/rustup em `~/.cargo`/`~/.rustup` (os scripts colocam `~/.cargo/bin` no `PATH`).
- SDK Android, NDK, JDK 17–21, licenças e alvos Rust Android: `android-setup.sh install` resolve
  em `$HOME/Android/Sdk` (ou `ANDROID_HOME`/`ANDROID_SDK_ROOT` se definidos), sem `sudo`.
- Se o host só tiver JDK incompatível (aqui o default é 27), o script baixa Temurin 17 local em
  `~/.local/share/anideck-android/jdk-17` ou usa o JDK 21 de `/usr/lib/jvm`.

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
bash client/scripts/android-build.sh init            # tauri android init (idempotente)
bash client/scripts/android-build.sh build           # debug APK universal arm64-v8a + x86_64
bash client/scripts/android-build.sh apk             # lista APK(s) gerado(s) e tamanho
bash client/scripts/android-build.sh install         # adb -s <serial> install -r <último APK>
bash client/scripts/android-build.sh launch          # am start do com.ravileal.anideck
```

O build usa `tauri android build --debug --apk --target aarch64 x86_64`: um APK debug universal
com `lib/arm64-v8a` (celular) e `lib/x86_64` (emulador). Flags/versões de cada build ficam em
`~/.cache/anideck-android/build-env.log` (sem segredo). Log e pid do emulador ficam no mesmo
diretório; `gen/android/app/build/` e `target/` não são commitados.

## Android — emulador e rede

- O AVD é headless (`-no-window -no-audio -no-boot-anim -no-snapshot -gpu
  swiftshader_indirect`); sem KVM grava `-no-accel` e o boot pode levar vários minutos.
- O emulador enxerga o host em `10.0.2.2`; alternativamente `adb reverse tcp:8482 tcp:8482`
  mapeia `127.0.0.1:8482` do emulador para o host.
- Descubra o IP do host na LAN sem gravar nada no repo:
  `ip -4 route get 1.1.1.1 | awk '{print $7; exit}'` (ou `hostname -I`).
  O AniDeck de produção responde em `http://<ip-do-host>:8482/` (mesmo host do
  `webos/config.js`, `192.168.1.12:8482`); o sandbox de dev/teste usa a porta `8481` do loopback.
- O shell da spec 72 resolve `ANIDECK_URL` > `~/.config/anideck/desktop.json` > default
  `http://192.168.1.12:8482/`. No Android essas fontes de desktop não existem; enquanto a fonte
  Android não for definida (spec 73/74), o app cai no default de LAN. Use o IP do host ou, no
  emulador, `adb reverse`/`10.0.2.2`.
- **Nunca** grave token, senha ou segredo no repo, no `desktop.json` versionado ou no APK; se o
  servidor exigir credencial, injete em runtime fora do repositório.

## Android — instalar no emulador ou no celular

```bash
# emulador (depois de emulator-start)
adb devices                       # deve listar emulator-5554 device
adb install -r client/src-tauri/gen/android/app/build/outputs/apk/debug/app-debug.apk
# ou: bash client/scripts/android-build.sh install
adb shell am start -n com.ravileal.anideck/.MainActivity   # ou: android-build.sh launch

# celular Android arm64 com depuração USB ligada
adb devices
adb install -r <caminho-do-apk-debug>
```

Ao terminar os testes: `bash client/scripts/android-setup.sh emulator-stop` e confira
`pgrep -af qemu-system` vazio. Não deixe emulador rodando.

## Android — avisos (HTTP LAN, clipboard, HLS)

- **HTTP cleartext:** Android 9+ bloqueia HTTP por padrão. Para URL LAN em `http://`, o
  `AndroidManifest.xml` gerado em `client/src-tauri/gen/android/app/src/main/` precisa de
  `android:usesCleartextTraffic="true"` (debug/teste) ou de um `network_security_config` restrito
  ao IP do AniDeck. Prefira `https` quando houver; nunca deixe cleartext em release.
- **Clipboard:** `navigator.clipboard` só existe em contexto seguro (`https` ou `localhost`);
  em `http://<ip-lan>` a WebView nega e o fallback de cópia do app web (spec 59) é o caminho.
- **HLS/codecs:** o WebView Android (Chromium) usa MSE; H.264/AAC tendem a funcionar, HEVC e
  legendas/live cues variam por aparelho/imagem. Validar playback e cópia no emulador/celular.
- **Assinatura:** debug usa a keystore de debug do Gradle (`~/.android/debug.keystore`); release
  exige keystore própria fora do repo (fora do escopo).
