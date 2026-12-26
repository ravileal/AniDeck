# AniDeck — client Tauri 2 (Android)

Shell fino Tauri 2 que carrega a URL do servidor AniDeck na WebView (o bundle web já embute o
`@ravileal/liveplay-player`; HLS/liveplay continua no servidor remoto). Sem front próprio, sem
cache offline, sem reescrever UI.

Nesta branch (`feat/tauri-android-setup`, spec 73) vive o **setup reproduzível do Android**:
scripts de toolchain/AVD/emulador e build helper. O app Tauri 2 (Linux desktop + Android) e o
`client/package.json`/`client/src-tauri/` são da spec 72 (`feat/tauri-linux-client`) e entram no
merge; até lá o `android-build.sh` falha com mensagem clara em vez de inventar binário.

```
client/
  scripts/
    android-env.sh    # paths/versões: SDK, NDK, JDK, ABIs, AVD (dono único)
    android-setup.sh  # status|install|jdk|rust|avd-create|emulator-start|emulator-stop
    android-build.sh  # status|init|build|apk|install|launch (usa tauri android)
  README.md           # este arquivo
```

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

## Subcomandos

```bash
bash client/scripts/android-setup.sh status          # local, sem rede: SDK/JDK/Rust/KVM/AVD
bash client/scripts/android-setup.sh install         # idempotente: SDK, licenças, pacotes, JDK, Rust
bash client/scripts/android-setup.sh jdk             # só garante JDK 17-21
bash client/scripts/android-setup.sh rust            # só alvos Rust Android
bash client/scripts/android-setup.sh avd-create      # AVD headless anideck35 (pixel_6)
bash client/scripts/android-setup.sh emulator-start  # sobe headless e espera boot (timeout 900s)
bash client/scripts/android-setup.sh emulator-stop   # derruba só o AVD iniciado pelo script

cd client && npm ci                                   # quando o client da spec 72 estiver na branch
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

## Emulador e rede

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

## Instalar no emulador ou no celular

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

## Avisos do Android (HTTP LAN, clipboard, HLS)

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
