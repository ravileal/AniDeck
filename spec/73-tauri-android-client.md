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
