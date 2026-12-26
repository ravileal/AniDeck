Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 73 — Tauri 2 Android client: setup reproduzível e plano do APK

## Objetivo

Client Tauri 2 do AniDeck para **celular Android arm64**, como shell fino: a WebView do
Android carrega a URL do servidor AniDeck (o bundle web já embute o `@ravileal/liveplay-player`;
o servidor HLS/liveplay continua remoto). Sem front próprio, sem API offline, sem reescrever UI.
Este spec cobre o **setup reproduzível no repo**; a geração/execução do APK debug no emulador
é o passo seguinte (seção "Próximo passo"), dependente do client Tauri da spec 72
(branch `feat/tauri-linux-client`), que ainda não está nesta branch.

## Escopo deste setup

- `spec/73-tauri-android-client.md` (este arquivo): objetivo, owner paths, decisão do emulador,
  critério de aceite verificável e riscos.
- `client/scripts/android-env.sh`: dono único de paths/versões do toolchain Android
  (`ANDROID_HOME`/`ANDROID_SDK_ROOT`, JDK, NDK, ABI alvos, nomes do AVD e portas), carregado por
  `android-setup.sh` e `android-build.sh`. Nada de segredo/token.
- `client/scripts/android-setup.sh`: idempotente, subcomandos `status|install|jdk|rust|avd-create|
  emulator-start|emulator-stop` (padrão `status`, só local). Instala cmdline-tools em
  `$HOME/Android/Sdk` (respeitando `ANDROID_HOME`/`ANDROID_SDK_ROOT`), aceita licenças, instala
  `platform-tools`, `build-tools`, `platform`, `ndk`, `emulator` e system image x86_64, alvos Rust
  Android e JDK 17–21 (baixa Temurin 17 local se o host só tiver JDK incompatível). Cria/sobe/
  desliga o AVD de teste headless.
- `client/scripts/android-build.sh`: esqueleto funcional para `init|build|apk|install|launch`,
  que exporta as variáveis do toolchain e chama `tauri android init`/`tauri android build
  --debug --apk` com os ABIs configurados (`arm64-v8a` para celular, `x86_64` para emulador).
  Falha com mensagem clara enquanto `client/package.json`/`client/src-tauri/` não existirem
  nesta branch; não inventa binário.
- `client/README.md`: seção Android (pré-requisitos, subcomandos, como descobrir IP/URL do
  AniDeck sem gravar token, instalação via `adb install -r`, aviso de cleartext/clipboard/HLS).
- `.gitignore`: ignora artefatos de build Android do client.
- `TODO.md`: plano e provas desta frente.

## Não-objetivos

- Android TV, Android ≤ 6, iOS, macOS, Windows, loja Play.
- Bundle offline/cache da API, proxy de HLS, front próprio, reescrever UI, IPC com o app web.
- Alterar `client/package.json`, `client/src-tauri/*` ou `client/web/` nesta frente (pertencem à
  spec 72 na worktree Linux; conflito evitado).
- Instalar/alterar serviço do host, daemon, cron, nginx, compose, sandbox, produção ou `/opt`.
- Push, merge, deploy, tag; assinar release/keystore de produção.
- Validar HLS com player real antes do APK existir (declarar não coberto).

## Owner paths (só estes)

- `client/scripts/android-env.sh`
- `client/scripts/android-setup.sh`
- `client/scripts/android-build.sh`
- `client/README.md`
- `spec/73-tauri-android-client.md`
- `TODO.md`
- `.gitignore` (somente entradas de artefatos Android do client)

## Ban-list (não tocar)

- Worktree `/home/ravi/projects/.worktrees/anideck-tauri-linux` (spec 72) e o repo principal
- `apps/**`, `packages/**`, `infra/**`, `scripts/**`, `webos/**`, `docs/**`
- `client/package.json`, `client/package-lock.json`, `client/src-tauri/**`, `client/web/**`
- `scripts/events.json`, `provision.yaml`, `VERSION`, `.github/`, `nginx/nginx.conf`
- Qualquer serviço/container/porta de produção

## Decisão do emulador (host x86_64 sem KVM)

Medido no host em 2026-12-25: `uname -m` = `x86_64`, `/dev/kvm` ausente, 16 CPUs, 31 GiB RAM.

- **ABIs do APK debug:** universal com `arm64-v8a` (celular real) **e** `x86_64` (emulador).
  O build usa `tauri android build --debug --apk --target aarch64 x86_64`, gerando um APK
  instalável nos dois alvos sem `--split-per-abi` (mais simples para `adb install -r`).
- **AVD:** `system-images;android-35;default;x86_64` (Android 15, imagem `default` sem Google
  Play services: mais leve e suficiente para WebView/rede), dispositivo `pixel_6` quando
  disponível. Criado com `avdmanager create avd -n anideck35`.
- **Sem KVM:** emulador roda com `-no-accel` (QEMU TCG), headless (`-no-window -no-audio
  -no-boot-anim -no-snapshot`) e `-gpu swiftshader_indirect`. Boot lento (expectativa de vários
  minutos; timeout padrão 900 s) e renderização por software. Por isso o AVD é x86_64 (TCG
  x86_64 no host x86_64 é o caminho mais direto); imagem ARM ficaria ainda mais lenta e não é
  necessária para provar o shell, já que o APK arm64-v8a é verificado por conteúdo (`unzip -l`)
  e o binário roda no emulador x86_64. Se no futuro houver KVM, o mesmo script detecta
  `/dev/kvm` gravável e liga a aceleração automaticamente.
- **Rede do emulador:** o emulador alcança o host em `10.0.2.2`; `adb reverse tcp:8482 tcp:8482`
  também serve para servidor local ouvindo em `127.0.0.1`. Na LAN, usar o IP do host (porta 8482
  do AniDeck; mesmo host do `webos/config.js`, `192.168.1.12:8482`). Nunca gravar token/segredo
  no repo nem no APK.

## Setup reproduzível (comandos)

```bash
bash client/scripts/android-setup.sh status          # local, sem rede
bash client/scripts/android-setup.sh install         # idempotente: SDK + pacotes + licenças + JDK + rust targets
bash client/scripts/android-setup.sh avd-create      # cria o AVD headless
bash client/scripts/android-setup.sh emulator-start  # sobe headless e espera boot; grava pid/log em ~/.cache/anideck-android
bash client/scripts/android-setup.sh emulator-stop   # adb emu kill + fallback no pid file
bash client/scripts/android-build.sh init            # tauri android init (quando o client da spec 72 existir)
bash client/scripts/android-build.sh build           # debug APK universal arm64-v8a + x86_64
bash client/scripts/android-build.sh apk             # lista APK gerado(s)
bash client/scripts/android-build.sh install         # adb install -r
bash client/scripts/android-build.sh launch          # am start do com.ravileal.anideck
```

Versões padrão (sobrescrevíveis por ambiente em `android-env.sh`): API 35, build-tools 35.0.1,
NDK 27.3.13750724, cmdline-tools 11076708, system image `system-images;android-35;default;x86_64`,
JDK 17–21 (preferência: `JAVA_HOME`, `/usr/lib/jvm/java-21-openjdk`, Temurin 17 local em
`~/.local/share/anideck-android/jdk-17`), alvos Rust `aarch64-linux-android` e
`x86_64-linux-android`. O host atual tem JDK 27 em `/usr/bin/java`, incompatível com o Gradle do
Tauri; o script usa o JDK 21 do sistema ou baixa o Temurin 17 local, sem sudo.

## Critério de aceite

### Setup (esta frente — verificável sem SDK/emulador rodando)

- **A1 scripts:** `bash -n client/scripts/android-env.sh client/scripts/android-setup.sh
  client/scripts/android-build.sh` exit 0; `client/scripts/android-setup.sh status` roda só
  localmente (sem sdkmanager/adb server/rede) e imprime SDK, JDK, alvos Rust, KVM e AVDs.
- **A2 idempotência/segurança:** nenhum segredo/token em arquivo/argv; `install` pode ser
  reexecutado sem quebrar (baixa cmdline-tools/JDK só se ausente; `sdkmanager --install` é
  idempotente; AVD existente não é recriado sem `ANIDECK_AVD_RECREATE=1`); `emulator-start` usa
  `-no-accel` quando `/dev/kvm` não é gravável, `-gpu swiftshader_indirect`, headless, e grava
  pid/log fora do repo.
- **A3 build helper:** `android-build.sh` falha com mensagem clara e exit ≠ 0 quando
  `client/package.json`/`client/src-tauri/` não existem; não cria binário falso; help lista os
  subcomandos; `init` é idempotente quando `gen/android` já existe.
- **A4 docs:** `client/README.md` tem pré-requisitos, subcomandos, descoberta de IP/URL, `adb
  install -r` (emulador e celular), aviso de `usesCleartextTraffic`/network security config para
  HTTP LAN e de clipboard (`navigator.clipboard` exige contexto seguro), e HLS/WebView.
- **A5 repo:** `git diff --check` limpo; `pnpm -s format:check` verde; `node scripts/gate.sh`
  imprime `GATE: PASS` sem precisar do toolchain Android; commits locais com paths explícitos na
  branch `feat/tauri-android-setup`; sem push/merge/deploy/tag; sem emulador/processo deixado
  rodando; `status`/`git status --short` limpos ao final.

### Próximo passo — APK debug no emulador (pendente do client da spec 72)

- **B1 init/build:** `android-build.sh init` e `build` exit 0; APK debug em
  `client/src-tauri/gen/android/app/build/outputs/apk/` com tamanho e tempo medidos.
- **B2 ABIs:** `unzip -l <apk>` contém `lib/arm64-v8a/libanideck_lib.so` **e**
  `lib/x86_64/libanideck_lib.so`; `aapt dump badging` (ou `apkanalyzer`) mostra package
  `com.ravileal.anideck`, `minSdkVersion` ≥ 24 e `versionCode`/`versionName`.
- **B3 emulador:** `avd-create` + `emulator-start` sobem o AVD headless sem KVM; `adb devices`
  mostra `emulator-5554 device`; `adb install -r <apk>` imprime `Success`.
- **B4 aberto e provado:** `android-build.sh launch` inicia o app; `adb shell pidof
  com.ravileal.anideck` não vazio; `adb exec-out screencap -p > /tmp/.../anideck-android.png`
  mostra a tela do AniDeck (shelf do modo TV ou fallback de servidor inalcançável com a URL), não
  tela branca/crash; log HTTP do servidor AniDeck registra GET da WebView Android (ou logcat
  mostra o host); `emulator-stop` e nenhum `qemu-system` restante.
- **B5 fechamento:** `TODO.md` e `Result` deste spec com os números medidos; achados de
  cleartext/clipboard/HLS registrados; sem push/merge/deploy/tag.

## Riscos e mitigações

- **WebView Android e codecs/HLS:** o player `@ravileal/liveplay-player` depende de MSE/hls.js
  no WebView; H.264/AAC são suportados na maioria dos aparelhos, mas HEVC/legendas e live cues
  variam; `navigator.clipboard` só existe em contexto seguro (https/localhost) — sobre HTTP LAN o
  fallback de cópia da spec 59 é o caminho. Validar no emulador (`default` image traz WebView
  atualizável) no passo B4/B5.
- **HTTP cleartext:** Android 9+ bloqueia HTTP por padrão; o shell aponta para URL LAN HTTP. No
  passo do APK será necessário `android:usesCleartextTraffic="true"` no `AndroidManifest.xml`
  gerado (ou `network_security_config` restrito ao IP do servidor), usado só em debug/teste;
  nunca embutir token. O README documenta o ajuste.
- **Assinatura:** o build debug usa a keystore de debug gerada pelo Gradle (`~/.android/
  debug.keystore`), suficiente para sideload/emulador; release exige keystore própria fora do
  repo (fora do escopo).
- **Toolchain:** Tauri Android exige SDK + NDK + JDK 17–21 + alvos Rust + Gradle; o host tem JDK
  27 como default (incompatível), Rust em `~/.cargo/bin` fora do PATH deste shell e sem KVM.
  `android-env.sh` centraliza PATH/JAVA_HOME/NDK_HOME para os dois scripts.
- **Tempo/tamanho:** primeira build baixa Gradle (~centenas de MB), compila Rust para 2 ABIs e
  gera APK de dezenas de MB (debug); emulador sem KVM pode levar minutos para bootar. Medir e
  registrar tempos; `target/`/Gradle não devem ser commitados.
- **Versões:** NDK/build-tools/platform precisam casar com o plugin Gradle gerado pelo Tauri
  2.13.1; se o Gradle pedir outra versão, `sdkmanager` pode baixá-la com licenças aceitas ou
  ajustar as variáveis `ANIDECK_ANDROID_*` em `android-env.sh`.
- **URL no Android:** a spec 72 resolve URL por `ANIDECK_URL`/`~/.config/anideck/desktop.json`/
  default, fontes que não existem no Android. No passo seguinte, usar o default
  `http://192.168.1.12:8482/` ou override de build (`option_env!("ANIDECK_URL")`), com
  `10.0.2.2`/`adb reverse` no emulador; decisão registrada no spec 74 se mudar o shell.
- **Paralelismo com a spec 72:** o client ainda não está nesta branch; o README desta frente é
  mínimo (Android) e pode precisar de merge manual quando `feat/tauri-linux-client` convergir.

## Result (executor, 2026-12-25)

Setup entregue e medido; APK/passo de execução ainda bloqueado pelo client da spec 72 ausente
nesta branch (`client/package.json`/`client/src-tauri/` não existem em `55682092`).

- **Arquivos:** `spec/73-tauri-android-client.md` (181 linhas), `client/README.md` (104),
  `client/scripts/android-env.sh` (123), `client/scripts/android-setup.sh` (373),
  `client/scripts/android-build.sh` (258), `TODO.md` (seção Android), `.gitignore` (+10 linhas).
- **Sintaxe:** `bash -n` nos três scripts exit 0 (`bash-n: OK`).
- **Status local (exit 0, sem rede, sem adb server):** `ANDROID_HOME=/home/ravi/Android/Sdk`,
  cmdline-tools 19.0, platform-tools 37.0.3, platforms `android-35 android-36 android-37.0`,
  build-tools `35.0.1 36.1.0 37.0.0`, NDK `27.3.13750724`, emulator 37.3.10, system image
  `system-images;android-35;default;x86_64` instalada, JDK `/usr/lib/jvm/java-21-openjdk`
  (21.0.13.1), rustup `/home/ravi/.cargo/bin/rustup` com alvos Android
  `aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android`;
  `kvm: unavailable`; AVD `anideck35` ainda ausente; `emulator pid: none`.
- **Subcomandos seguros executados:** `android-setup.sh rust` → `aarch64-linux-android` e
  `x86_64-linux-android` já instalados, exit 0; `android-setup.sh jdk` → JDK 21 do sistema,
  exit 0; `android-build.sh status` exit 0 (client ausente, gen/android ausente, apk none);
  `android-build.sh build` e `init` → exit 1 com mensagem clara de client ausente (sem inventar
  binário); `help` dos dois scripts lista subcomandos.
- **Validação do repo:** `pnpm install --frozen-lockfile --prefer-offline` (worktree precisava de
  `node_modules` para o gate) `Done in 1.5s`; `git diff --check` limpo; `pnpm -s format:check`
  exit 0; `node scripts/gate.sh` exit 0 `GATE: PASS` 8/10 steps (testes: domain 51, event-hub 39,
  indexers 832+1 skipped, api 2439+1 skipped, web 1578; player-contract skipped player down,
  visual skipped).
- **Não executado de propósito:** `install`, `avd-create`, `emulator-start`, `emulator-stop`,
  build/instalação do APK — o toolchain estava sendo instalado em paralelo por outro subagente e a
  frente não podia conflitar; `pgrep -af qemu-system` vazio ao final, nenhum emulador/processo
  deixado rodando por esta frente.
- **Commit local:** `999334c9 feat(client): add reproducible Android setup scripts and spec`
  (7 caminhos explícitos, branch `feat/tauri-android-setup`; sem push/merge/deploy/tag).
- **Pendente (TODO seção "Próximo passo"):** integrar o client Tauri da spec 72 (`npm ci`,
  `android-build.sh init`), decidir a fonte de URL no Android, rodar `install`/`avd-create`/
  `emulator-start`, buildar APK debug universal `arm64-v8a`+`x86_64`, `adb install -r`, abrir e
  capturar screenshot/log HTTP (B1–B5).

## Result — follow-up APK debug, emulador e release (2026-12-26)

Operador autorizou explicitamente, para esta frente, merge ff-only dos commits na `main`, push
`origin main`, tag `client-v0.1.0` e prerelease GitHub com o APK debug (sobrescreve o
"sem push/merge/deploy/tag" das frentes anteriores). A branch `feat/tauri-android-build` foi
rebaseada sobre a `main` atual (`d91b2b68`, preservando `f32a9f70` e o merge do AppImage) antes
do push; sem force push e sem mover a tag `latest` ou releases v1.x.

- **Código/scripts:** `client/src-tauri/Cargo.toml` ganhou `[lib] anideck_lib` com
  `staticlib/cdylib/rlib`; novo `client/src-tauri/src/lib.rs` com `run()` e
  `#[cfg_attr(mobile, tauri::mobile_entry_point)]`; `main.rs` só chama `anideck_lib::run()`.
  `url_config.rs` resolve `ANIDECK_URL` runtime > `desktop.json` > `ANIDECK_URL` de build
  (`option_env!("ANIDECK_URL")`) > default `http://192.168.1.12:8482/`; `npm run test:url`
  passou 11 testes. `android-env.sh` exige JDK 17–21 com `javac` e acha o Temurin local
  `~/.local/share/jdk21` (o Java 21 do sistema é JRE-only e o default é 27);
  `android-setup.sh emulator-start` usa TCG `-accel off` + `ANDROID_I_WANT_MY_TCG=yes` (emulator
  37+ recusa TCG sem o opt-in); typo `ANDIDECK_ANDROID_REINIT` corrigido em `android-build.sh`.
- **Cleartext debug:** o template gerado pelo Tauri 2.13.1 já traz
  `android:usesCleartextTraffic="${usesCleartextTraffic}"` com placeholder `true` no build debug
  e `false` no release (`gen/android/app/build.gradle.kts`); nenhuma edição de manifesto foi
  necessária. Para release futuro, usar https ou network security config restrito.
- **APK final (URL de produção):** compilado com
  `ANIDECK_URL=http://192.168.1.12/ bash client/scripts/android-build.sh build`;
  `client/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`,
  **256.546.677 B**, sha256
  **`51d9779bb64de7c5fdb5103d60c1b7ae903f3f517024ce1443f1edd06b4fbe7c`**. Build inicial frio
  (primeiro APK, URL marcadora `10.0.2.2:8765`) levou **155 s**; rebuild final com URL de
  produção levou **7 s** incremental (Cargo/Gradle aquecidos) após limpar `outputs/apk`.
  Gotcha: rebuild incremental com a APK antiga presente gerou 381.377.949 B com um bloco órfão
  de ~124,8 MB; apagar `gen/android/app/build/outputs/apk` antes do build final restaurou o
  tamanho normal.
- **Conteúdo/ABIs:** `lib/arm64-v8a/libanideck_lib.so` 124.457.448 B e
  `lib/x86_64/libanideck_lib.so` 124.828.096 B; `aapt2 dump badging`:
  `com.ravileal.anideck`, versionCode `1000`, versionName `0.1.0`, minSdk `24`, targetSdk `37`,
  `native-code: arm64-v8a x86_64`, launchable `.MainActivity`. Strings das duas libs contêm
  `ANIDECK_URLhttp://192.168.1.12/` (1 ocorrência cada), provando a URL embutida.
- **Emulador (sem KVM):** AVD existente `anideck_nodev_api35` (Android 15 x86_64; só há imagem
  `system-images;android-35;default;x86_64`, então não foi criado outro AVD); boot headless
  **158 s** com `-gpu swangle -cores 2 -memory 3072 -accel off -no-snapshot` e
  `ANDROID_I_WANT_MY_TCG=yes` (boot anterior com `swiftshader_indirect` e 4 cores: 247 s).
  `adb install -r` final: `Success` em **141 s**; `pm list packages` mostra
  `package:com.ravileal.anideck`. Launch medido: WebView fez `GET /` no nginx em **35 s**; app
  vivo com `pid=2449` e `topResumedActivity=com.ravileal.anideck/.MainActivity` nos screenshots
  iniciais. Log do nginx em `03:50:45Z`: `192.168.1.12 - - "GET / HTTP/1.1" 200 966` com UA
  `Mozilla/5.0 (Linux; Android 15; ... wv) ... Chrome/124.0.6367.219 Mobile Safari/537.36`
  (segundo launch com cache: 304 em `03:53:35Z`).
- **Limitação determinística TCG/WebView:** o renderer WebView 124 morre com `SIGTRAP` code
  128 em `libwebviewchromium.so+0x17971cc` (BuildId `68dabd...`, verificação de checksum do
  snapshot V8 sob TCG) ~40–60 s após o GET; o app então aborta por
  `[FATAL:crashpad_client_linux.cc(745)] Render process ...'s crash wasn't handled ...`.
  Repetiu em `swiftshader_indirect`/4 cores, `swangle`/4 e 2 cores, no WebView shell padrão e com
  `--no-sandbox`, `--disable-features=AndroidSurfaceControl,WebViewSurfaceControl` ou
  `--js-flags=--no-verify-snapshot-checksum`; a screenshot capturada antes do crash mostra só o
  frame branco (`/tmp/opencode/android-final-1.png`). O crash é do WebView do AVD x86_64 sob
  TCG, não do shell Tauri; prova visual legível e playback HLS/clipboard ficam pendentes de
  emulador com KVM ou celular real.
- **URL Android decidida:** neste host o AniDeck de produção é servido pelo nginx em
  `http://192.168.1.12/` (porta 80; `/health` 200); `http://192.168.1.12:8482/` recusa conexão.
  O override de build `option_env!("ANIDECK_URL")` foi implementado (TDD: 3 testes novos,
  `npm run test:url` 11 verdes) e o APK final usa `http://192.168.1.12/`; o default
  `http://192.168.1.12:8482/` foi mantido para o desktop/LAN.
- **Critérios:** **B1 PASS** (init/build exit 0, tamanho/tempo medidos); **B2 PASS** (ABIs,
  package, minSdk/version); **B3 PASS** (emulador headless sem KVM, `adb devices` `emulator-5554
  device`, install `Success`; `avd-create` não foi necessário); **B4 PARCIAL** (launch, pid,
  `topResumedActivity` e GET HTTP 200 da WebView com UA Android provados; screenshot legível e
  logcat sem crash NÃO atingidos pela limitação TCG acima); **B5 PASS** (docs/Result/TODO,
  validações, commits explícitos, release autorizada e limpeza).
- **Validações finais:** `bash -n` nos scripts Android exit 0; `git diff --check` limpo;
  `pnpm -s format:check` exit 0; `PATH="$HOME/.cargo/bin:$PATH" npm run test:url` 11 passed;
  `node scripts/gate.sh` `GATE: PASS`.
- **Limpeza:** emulador parado, `pgrep -af qemu-system` vazio, servidor marcador encerrado
  (porta 8765 fechada), `webview-command-line` removido do emulador.
- **Release (autorizada):** tag `client-v0.1.0` no commit da `main` publicada que contém estes
  commits (sobre `d91b2b68`, preservando `f32a9f70`); prerelease
  `https://github.com/ravileal/AniDeck/releases/tag/client-v0.1.0` com assets
  `AniDeck-0.1.0-android-debug.apk` (256.546.677 B, sha256 acima) e
  `AniDeck-0.1.0-android-debug.apk.sha256`; tag `latest` e releases v1.x intocadas.

## Result — follow-up 0.1.1: ícone oficial + URL DNS local (2026-12-26)

Executado na worktree `anideck-android-icon-dns`, branch `feat/android-icon-dns`; spec completa em
`spec/77-android-icon-dns.md`.

- **Ícone:** `client/scripts/android-icons.sh` roda `tauri icon` sobre
  `apps/web/public/brand/app-icon-512.png` (sha256 `d273dd11e89a6dd23f728021640fd41c7468a7c844d9561c9df0df9fa966f897`)
  e sincroniza os 4 ícones desktop versionados + os 5 densidades de `mipmap-*` (`ic_launcher`,
  `ic_launcher_round`, `ic_launcher_foreground`) e `mipmap-anydpi-v26/ic_launcher.xml` +
  `values/ic_launcher_background.xml` (`#0B1422`) em `gen/android/app/src/main/res`. O adaptive
  foreground é reduzido a 62% centrado sobre `#0B1422` para caber no safe zone do mask Android. O
  `android-build.sh` chama o script em `init` (inclusive quando pula por `gen/android` existente)
  e antes de todo `build`; um `gen/android` apagado + `init` + `build` reproduziu o mesmo APK byte
  a byte. Os 15 PNGs de mipmap extraídos do APK têm sha256 idêntico aos gerados pelo script; os
  ícones default do Tauri e os antigos (`icons/icon.png` 68.848 B, marca minúscula em preto) não
  estão no APK.
- **URL/DNS:** APK compilado com `ANIDECK_URL=http://anideck.ravipc-cachy.local/`; a string
  `ANIDECK_URLhttp://anideck.ravipc-cachy.local/` aparece 1× em `lib/arm64-v8a/libanideck_lib.so`
  e 1× em `lib/x86_64/libanideck_lib.so`. `curl` no host contra esse nome: `/health` 200
  `{"status":"ok","db":"ok","hub":"ok","version":"1.17.0"}`, `/` com
  `<title>AniDeck — biblioteca de animes</title>`. `npm run test:url`: 12 passed (teste novo
  `accepts_lan_dns_hostname_with_hyphens`).
- **APK 0.1.1:** `client/dist/AniDeck-0.1.1-android-debug.apk` **256.691.225 B** (244,80 MiB),
  sha256 **`e499db323f1f1ae9224a9517ebec231c96520f4d8822298e8a1cc7c4caf72308`**; `aapt2 dump badging`:
  `com.ravileal.anideck`, versionCode `1001`, versionName `0.1.1`, minSdk `24`, targetSdk `37`,
  native-code `arm64-v8a x86_64`, label `AniDeck`, application-icon
  `res/mipmap-anydpi-v26/ic_launcher.xml`; manifest final `usesCleartextTraffic=true` (debug).
  Libs: `lib/arm64-v8a/libanideck_lib.so` 124.458.128 B, `lib/x86_64/libanideck_lib.so`
  124.918.704 B. Tempos: `init` fresco 3 s; build fresco (após limpar `outputs/apk`) 21 s; primeiro
  rebuild pós-mudança 31 s.
- **Emulador:** não iniciado nesta frente (limitação TCG/WebView da seção anterior); `pgrep -af
  qemu-system` vazio. Validação em aparelho real/HLS/visual continua pendente.
- **Release:** tag `client-v0.1.1` e prerelease
  `https://github.com/ravileal/AniDeck/releases/tag/client-v0.1.1` com
  `AniDeck-0.1.1-android-debug.apk` + `.sha256`; `client-v0.1.0`, `latest` e v1.x intocadas.

## Result — follow-up 0.1.2: permissão de rede local em runtime + ícone adaptativo (2026-12-26)

Branch `fix/android-local-network` (worktree `anideck-android-local-network`), spec completa em
`spec/78-android-local-network-icon.md`.

- **Permissão runtime:** `client/android/MainActivity.kt.template` + `client/scripts/android-patch.sh`
  instalam um `MainActivity` próprio em `gen/android` (antes só `enableEdgeToEdge(); super.onCreate()`),
  que detecta suporte a `ACCESS_LOCAL_NETWORK` (`SDK_INT >= 37` ou `getPermissionInfo`), chama o
  pedido em runtime via `WryActivity.requestPermissions` após `onResume`, recarrega a URL ao
  conceder (direto ou ao voltar de Configurações) e mostra diálogo de negação com Abrir
  configurações/Tentar novamente/Fechar; manifest ganha `uses-permission ACCESS_LOCAL_NETWORK` e
  `android:roundIcon`. O patch roda em `android-build.sh init` (inclusive ramo existente) e
  `build`. Causa do erro: APK 0.1.1 `targetSdk 37` sem pedido em runtime, dex sem o fluxo.
- **Ícone:** `android-icons.sh` agora grava o fundo derivado do canto da arte (`#0B1422`), gera
  `ic_launcher.xml` **e** `ic_launcher_round.xml` adaptativos; 0.1.1 tinha `#ffffffff` e nenhum
  `roundIcon`/XML round. `android-verify.sh` falha no 0.1.1 (9 itens) e passa no novo APK e em
  `gen/android`; hash dos assets patcheados estável antes/depois de `init` repetido.
- **APK 0.1.2:** `client/dist/AniDeck-0.1.2-android-debug.apk` **256.671.062 B**, sha256
  **`ffaa875141833bd18fea9c3d7748e57d35188381f04c4a70897d510cfe11df40`**, versionCode `1002`,
  versionName `0.1.2`, `com.ravileal.anideck`, ABIs `arm64-v8a`/`x86_64`, targetSdk 37, manifest
  com `ACCESS_LOCAL_NETWORK` e `roundIcon`, dex com `retryWebViewLoad`/texto do diálogo, recursos
  com `#ff0b1422` e XMLs adaptativos round/launcher, URL
  `ANIDECK_URLhttp://anideck.ravipc-cachy.local/` 1× em cada lib. Build fresco a partir de
  `gen/android` apagado: `init` + `build` 25 s.
- **Validações:** `bash -n` exit 0, `git diff --check` limpo, `pnpm -s format:check` exit 0,
  `node scripts/gate.sh` `GATE: PASS`, `npm run test:url` 12 passed. Emulador não iniciado
  (`pgrep` sem qemu); diálogo/reload/ícone no launcher real ficam para o celular do operador.
- **Release:** prerelease `client-v0.1.2` com `AniDeck-0.1.2-android-debug.apk` + `.sha256`;
  `client-v0.1.0`, `client-v0.1.1`, `latest` e v1.x intocadas.
