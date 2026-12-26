Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 77 — APK Android 0.1.1 com ícone AniDeck e URL DNS local

## Objetivo

Gerar um novo APK debug universal do client Tauri 2 Android (`client-v0.1.1`) com (1) o ícone
oficial do AniDeck no launcher Android, gerado de forma reproduzível a partir de
`apps/web/public/brand/app-icon-512.png`, e (2) a URL de build
`http://anideck.ravipc-cachy.local/` embutida nas duas ABIs. Publicar o APK e o `.sha256` como
prerelease `client-v0.1.1` no GitHub (`ravileal/AniDeck`), sem tocar na release `client-v0.1.0`,
na tag flutuante `latest` nem nas releases v1.x.

## Decisões do gestor (não reabrir sem motivo medido)

- **URL/DNS local:** `http://anideck.ravipc-cachy.local/` (avahi → `192.168.1.12`, nginx `/health`
  200, `/` com `AniDeck — biblioteca de animes`). Compilar com
  `ANIDECK_URL=http://anideck.ravipc-cachy.local/` (mecanismo `option_env!` já existente em
  `client/src-tauri/src/url_config.rs`). Não alterar DNS/avahi/nginx/produção.
- **Logo:** fonte única `apps/web/public/brand/app-icon-512.png`; `tauri icon` gera o conjunto
  desktop + Android (`mipmap-*`, `mipmap-anydpi-v26/ic_launcher.xml`, `values/ic_launcher_background.xml`).
  Os ícones atuais de `client/src-tauri/icons/` (marca minúscula em preto) e o default Tauri que o
  `tauri android init` copia para `gen/android/app/src/main/res/mipmap-*` devem ser substituídos.
  `gen/android/` é ignorado pelo git; a reprodução vem da fonte oficial + script commitado +
  integração no `android-build.sh` (`init` e `build`).
- **Versão/release:** nova versão real `0.1.1` em `client/package.json`,
  `client/package-lock.json`, `client/src-tauri/Cargo.toml`, `Cargo.lock` (pacote
  `anideck-desktop`) e `client/src-tauri/tauri.conf.json`; tag/release `client-v0.1.1`.
- **Publicação autorizada explicitamente pelo operador:** merge ff-only na `main`, push
  `origin main`, tag `client-v0.1.1`, push da tag, `gh release create client-v0.1.1` com
  `AniDeck-0.1.1-android-debug.apk` + `.sha256`, notas em português. Nunca imprimir token nem
  passá-lo em argv/log.

## Owner paths

- `spec/77-android-icon-dns.md`
- `TODO.md`
- `client/scripts/android-icons.sh` (novo)
- `client/scripts/android-build.sh`
- `client/scripts/appimage-hls-smoke.sh` (somente fallback de nome de versão, se necessário)
- `client/src-tauri/icons/{32x32,128x128,128x128@2x,icon}.png`
- `client/package.json`, `client/package-lock.json`
- `client/src-tauri/Cargo.toml`, `client/src-tauri/Cargo.lock`
- `client/src-tauri/tauri.conf.json`
- `client/src-tauri/src/url_config.rs` (testes, se necessário)
- `client/README.md`
- `spec/73-tauri-android-client.md` (Result do follow-up 0.1.1)

## Ban-list (não tocar)

- `scripts/events.json`, `provision.yaml`, `VERSION`, `.github/`, `nginx/nginx.conf`, `webos/`
- DNS/avahi/nginx/produção, `/opt/stacks/anime2`, repo principal `/home/ravi/projects/AniDeck`
  (o trabalho acontece na worktree `anideck-android-icon-dns`)
- Outras worktrees/branches; tag `latest`; release `client-v0.1.0`; releases v1.x
- `apps/**`, `packages/**`, `infra/**`, `scripts/**`, `docs/**` (exceto leitura da arte oficial)
- APK/artefatos commitados (`client/dist/` é ignorado)

## Critério de aceite

- **A1 ícone reproduzível:** `client/scripts/android-icons.sh` usa `tauri icon` sobre
  `apps/web/public/brand/app-icon-512.png`, sincroniza `client/src-tauri/icons/` (desktop) e o
  launcher Android em `gen/android/app/src/main/res`; `android-build.sh init` e `build` chamam o
  script; `bash -n` exit 0; rodar o script duas vezes é idempotente (hashes estáveis).
- **A2 ícone no APK:** o APK final contém os mipmaps/`ic_launcher.xml` gerados da arte oficial
  (hash/dimensões conferidos contra a saída do `tauri icon`), **não** o logo default do Tauri;
  `aapt2 dump badging` mostra `application-icon`/`application-label`; extrair o launcher
  (`mipmap-xxxhdpi/ic_launcher.png`/foreground) do APK e gerar PNG de conferência em
  `/tmp/opencode/android-icon-*.png`.
- **A3 URL embutida:** strings nas duas libs nativas (`lib/arm64-v8a/libanideck_lib.so`,
  `lib/x86_64/libanideck_lib.so`) contêm `ANIDECK_URLhttp://anideck.ravipc-cachy.local/`;
  `npm run test:url` verde; `curl` read-only contra o DNS local confirma Host/resposta.
- **A4 APK/versão:** APK debug universal `arm64-v8a` + `x86_64`, package
  `com.ravileal.anideck`, `versionName 0.1.1`, `versionCode` coerente, minSdk ≥ 24;
  caminho, tamanho, sha256, tempos medidos; cleartext HTTP habilitado só no debug
  (`usesCleartextTraffic=true` no manifest final); cópia ignorada em `client/dist/`.
- **A5 qualidade:** `bash -n` nos scripts tocados; `git diff --check` limpo;
  `pnpm -s format:check` verde; `node scripts/gate.sh` `GATE: PASS`.
- **A6 docs:** `spec/77` Result com números medidos, `spec/73` Result do follow-up,
  `client/README.md` (ícone, versão 0.1.1, URL DNS local, release) e `TODO.md` atualizados.
- **A7 release:** commits explícitos na branch, merge ff-only na `main`, push `origin main`,
  tag `client-v0.1.1` no commit publicado, push da tag, prerelease com APK renomeado
  `AniDeck-0.1.1-android-debug.apk` + `.sha256`; `gh release view client-v0.1.1` e
  `git ls-remote` confirmam; `client-v0.1.0`, `latest` e v1.x intocadas; worktree e branch
  limpas/removidas; `pgrep -af qemu-system` vazio.

## Riscos

- `tauri icon` num PNG RGB sem transparência gera arte opaca; o adaptive icon usa foreground cheio
  e background `#FFFFFF`, mas o mask Android só mostra a região central da arte (conferir visual do
  launcher extraído).
- Rebuild incremental com `outputs/apk` sujo pode gerar bloco órfão (spec 73): limpar
  `gen/android/app/build/outputs/apk` antes do build final.
- Emulador sem KVM tem crash determinístico do renderer WebView (spec 73 B4 parcial); a prova
  desta frente é sobre o APK, ícone e URL embutida, sem depender de emulador.
- `pnpm install` na worktree pode ser necessário para o gate (node_modules não é versionado).

## Result (executor, 2026-12-26)

- **Versão:** `0.1.1` em `client/package.json`, `client/package-lock.json` (root e
  `packages[""]`), `client/src-tauri/Cargo.toml`, `Cargo.lock` (pacote `anideck-desktop`) e
  `client/src-tauri/tauri.conf.json`.
- **Ícone reproduzível:** `client/scripts/android-icons.sh` (novo, `bash -n` exit 0) usa `tauri
  icon` sobre `apps/web/public/brand/app-icon-512.png` (sha256
  `d273dd11e89a6dd23f728021640fd41c7468a7c844d9561c9df0df9fa966f897`, 512×512 RGB) e sincroniza
  `client/src-tauri/icons/{32x32,128x128,128x128@2x,icon}.png` (novos tamanhos 2.488/18.698/55.183/149.576 B)
  e `gen/android/app/src/main/res`: 15 PNGs (`mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/
  ic_launcher{,_round,_foreground}.png`), `mipmap-anydpi-v26/ic_launcher.xml` e
  `values/ic_launcher_background.xml` (`#0B1422`); remove os drawables default não referenciados.
  Adaptive foreground: arte reduzida a 62% (`ANIDECK_ADAPTIVE_FG_SCALE`) centrada sobre `#0B1422`
  no canvas 108dp para o mask Android (~66dp) não cortar a marca; `-strip` para PNG determinístico.
  Idempotência: dois runs consecutivos geraram hashes idênticos (`diff` vazio, 26 arquivos);
  `gen/android` apagado + `android-build.sh init` (3 s) + `android-build.sh build` (21 s) gerou o
  APK com o mesmo sha256. `android-build.sh` chama o script no `init` (inclusive no ramo "já
  existe") e antes de todo `build`.
- **Prova do ícone no APK:** `unzip -q APK 'res/mipmap-*'` e `sha256sum`: os 15 PNGs extraídos
  (renomeados por aapt2 como `mipmap-*-v4`) têm hash idêntico aos 15 gerados em
  `gen/android/app/src/main/res` (ex.: `xxxhdpi/ic_launcher.png`
  `e816d0c1c3b4d27f4ac5b0d2d65d97bbe70ec1b7d5fb9873e897f03f28530fe8`, `ic_launcher_foreground.png`
  `ef2cf93bcfc23574d06548f7cbfe73ad5655c96d42cd612e0d3555e78c6bccfd`,
  `ic_launcher_round.png` `6a7a758912f6fee01a4aba84b7ddfe7021b62421b3e1a91fd0c0048b24fa307e`).
  `aapt2 dump badging`: `application-icon-*: res/mipmap-anydpi-v26/ic_launcher.xml`,
  `application-label: AniDeck`; `aapt2 dump resources` lista `mipmap/ic_launcher{,_foreground,_round}`.
  PNGs de conferência extraídos do APK: `/tmp/opencode/android-icon-apk-launcher.png` (192×192),
  `/tmp/opencode/android-icon-apk-foreground.png` (432×432, foreground adaptativo já reduzido),
  `/tmp/opencode/android-icon-apk-round.png` e o comparativo visual
  `/tmp/opencode/android-icon-compare.png` (arte oficial, launcher, máscara circular do adaptive,
  round). Evidências em `/tmp/opencode/android-011-evidence/`.
- **URL:** `ANIDECK_URL=http://anideck.ravipc-cachy.local/` embutida; `strings` nas duas libs
  nativas contam 1× `ANIDECK_URLhttp://anideck.ravipc-cachy.local/` em cada ABI. `curl` read-only:
  `/health` 200 `{"status":"ok","db":"ok","hub":"ok","version":"1.17.0"}` e `/` com
  `<title>AniDeck — biblioteca de animes</title>`. `PATH="$HOME/.cargo/bin:$PATH" npm run test:url`:
  12 passed (novo teste `accepts_lan_dns_hostname_with_hyphens`).
- **APK:** `client/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`
  e cópia ignorada `client/dist/AniDeck-0.1.1-android-debug.apk` (e `.sha256`), **256.691.225 B**
  (244,80 MiB), sha256
  **`e499db323f1f1ae9224a9517ebec231c96520f4d8822298e8a1cc7c4caf72308`**. `aapt2 dump badging`:
  package `com.ravileal.anideck`, versionCode `1001`, versionName `0.1.1`, minSdk `24`, targetSdk
  `37`, native-code `arm64-v8a x86_64`, launchable `com.ravileal.anideck.MainActivity`; manifest
  final `usesCleartextTraffic=true`. `unzip -l`: `lib/arm64-v8a/libanideck_lib.so` 124.458.128 B,
  `lib/x86_64/libanideck_lib.so` 124.918.704 B. Tempos: build inicial 31 s, rebuild limpo 9 s e
  15 s, `init` fresco 3 s + build fresco 21 s (APK idêntico).
- **Emulador:** não iniciado (`pgrep -af qemu-system` vazio; sem KVM/TCG depende da limitação já
  registrada na spec 73); HLS/visual em aparelho não validados.
- **Validações:** `bash -n` nos scripts tocados exit 0; `git diff --check` limpo; `pnpm -s
  format:check` exit 0; `node scripts/gate.sh` `GATE: PASS`.
- **Release:** merge ff-only na `main` (`c399c920..b4ecf3ae`), push `origin main`, tag
  `client-v0.1.1` no commit `b4ecf3aeb13d6492c112e14561766e3b7cebba66` e prerelease
  `https://github.com/ravileal/AniDeck/releases/tag/client-v0.1.1` com
  `AniDeck-0.1.1-android-debug.apk` (256.691.225 B, digest GitHub
  `sha256:e499db323f1f1ae9224a9517ebec231c96520f4d8822298e8a1cc7c4caf72308`) e
  `AniDeck-0.1.1-android-debug.apk.sha256` (conf. `gh release view`);
  `client-v0.1.0`, `latest` e releases v1.x intocadas; worktree e branch local removidas.
