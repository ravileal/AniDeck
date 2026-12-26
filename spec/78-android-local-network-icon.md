Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 78 — APK Android 0.1.2: permissão de rede local em runtime e ícone adaptativo corrigido

## Objetivo

Corrigir os dois bugs reportados pelo operador no APK `client-v0.1.1` em celular Android real:
(1) WebView bloqueada com `net::ERR_LOCAL_NETWORK_PERMISSION_MISSING` para a URL DNS local
`http://anideck.ravipc-cachy.local/` e também para o IP `http://192.168.1.12/`; (2) ícone do
launcher/arquivo mostrando fallback padrão do Android (robô) com o background adaptativo branco
(`#FFFFFF`) em vez do fundo escuro da arte (`#0B1422`). Gerar APK debug universal `0.1.2`
reproduzível a partir de `gen/android` apagado + `init` + `build`, e publicar como prerelease
`client-v0.1.2` (`ravileal/AniDeck`) sem tocar `client-v0.1.0`, `client-v0.1.1`, `latest` ou v1.x.

## Diagnóstico medido (0.1.1)

- Manifest final do APK: `targetSdkVersion=37`, `compileSdkVersion=37`, `ACCESS_LOCAL_NETWORK` vem
  do manifest `debug` do AAR do Tauri; `usesCleartextTraffic=true`; ícone `@mipmap/ic_launcher`.
  O app **não pede a permissão em runtime**: `MainActivity.kt` gerado é só `enableEdgeToEdge();
  super.onCreate()`, e a permissão é perigosa no grupo `NEARBY_DEVICES` no Android 17 (API 37)
  — enforcement também aparece em Android 16 atualizado com app `targetSdk 37`. A WebView herda o
  estado de permissão do host e falha com `ERR_LOCAL_NETWORK_PERMISSION_MISSING` inclusive para IP
  privado; rede local `.local` (mDNS) também está coberta pela regra oficial.
- Ícone: `res/mipmap-*` contém a arte AniDeck, mas `aapt2 dump resources` mostra
  `color/ic_launcher_background = #ffffffff`; `android-icons.sh` copiava o
  `values/ic_launcher_background.xml` gerado pelo `tauri icon` (branco), apesar do foreground
  adaptativo ser composto sobre `#0B1422`. Não existe `mipmap-anydpi-v26/ic_launcher_round.xml` nem
  `android:roundIcon` no manifest; o ícone legado `ic_launcher_round.png` é PNG comum. O fallback
  de robô em launcher/arquivo também é compatível com cache antigo do launcher após instalar por
  cima (o instalador mostra a arte do APK novo); a release deve orientar desinstalar/reinstalar ou
  reiniciar o launcher e o `android-verify.sh` prova os recursos embutidos.

## Decisões (não reabrir sem motivo medido)

- **URL:** manter `http://anideck.ravipc-cachy.local/` como default embutido (pedido do operador);
  após a permissão o IP `.12` também funciona, mas não vira default. Sem override no Android.
- **Fluxo de permissão:** `MainActivity.kt` próprio versionado como template
  (`client/android/MainActivity.kt.template`) e instalado por `client/scripts/android-patch.sh`
  em `gen/android` (gitignored, regenerado por `init`), chamado por `android-build.sh` em `init` e
  `build`. Ele:
  - detecta suporte à permissão por `SDK_INT >= 37` ou `PackageManager.getPermissionInfo`
    (cobre Android 16 com enforcement retroportado sem quebrar APIs antigas, onde acesso local é
    implícito via `INTERNET` e nada é pedido);
  - em `onResume` (via `post` no `decorView`, com Activity já resumida), se não concedida, chama
    `requestPermissions(arrayOf("android.permission.ACCESS_LOCAL_NETWORK"))` pelo launcher do
    `WryActivity`; se já concedida não pede e o load inicial funciona;
  - ao conceder, recarrega a URL falha (`loadUrl` se URL http/https atual, senão `reload`) via
    `onWebViewCreate`/callback; ao retornar de Configurações com permissão concedida, `onResume`
    recarrega;
  - ao negar, abre diálogo nativo claro com "Abrir configurações", "Tentar novamente" e "Fechar"
    (Toast explicativo), sem loop de request automático;
  - manifest ganha `<uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK" />`
    (vale também para futuro release) e `android:roundIcon="@mipmap/ic_launcher_round"`.
- **Ícone:** `android-icons.sh` deriva a cor de fundo do canto da arte oficial (`#0B1422`), gera
  `ic_launcher.xml` **e** `ic_launcher_round.xml` adaptativos apontando
  `@color/ic_launcher_background` + `@mipmap/ic_launcher_foreground`, e grava
  `values/ic_launcher_background.xml` com essa cor (nunca o branco do `tauri icon`).
- **Versão/release:** `0.1.2` em `client/package.json`, `client/package-lock.json`,
  `client/src-tauri/Cargo.toml`, `Cargo.lock` e `tauri.conf.json`; tag/release `client-v0.1.2`
  prerelease com `AniDeck-0.1.2-android-debug.apk` + `.sha256`.

## Owner paths

- `spec/78-android-local-network-icon.md`
- `TODO.md`
- `client/android/MainActivity.kt.template` (novo)
- `client/scripts/android-patch.sh` (novo)
- `client/scripts/android-verify.sh` (novo)
- `client/scripts/android-icons.sh`
- `client/scripts/android-build.sh`
- `client/package.json`, `client/package-lock.json`
- `client/src-tauri/Cargo.toml`, `client/src-tauri/Cargo.lock`
- `client/src-tauri/tauri.conf.json`
- `client/README.md`
- `spec/73-tauri-android-client.md` (Result follow-up 0.1.2)

## Ban-list (não tocar)

- `scripts/events.json`, `provision.yaml`, `VERSION`, `.github/`, `nginx/nginx.conf`, `webos/`
- DNS/avahi/nginx/produção, `/opt/stacks/anime2`, repo principal `/home/ravi/projects/AniDeck`,
  worktree `anideck-episode-centre-pointer`
- Releases/tags `client-v0.1.0`, `client-v0.1.1`, `latest`, v1.x
- `apps/**`, `packages/**`, `infra/**`, `scripts/**`, `docs/**`
- Artefatos APK commitados (`client/dist/` é ignorado)

## Critério de aceite

- **A1 permissão runtime no código/fonte:** template/patch contêm request de
  `ACCESS_LOCAL_NETWORK`, gate de API/suporte, diálogo de negação e reload; manifest fonte tem
  `ACCESS_LOCAL_NETWORK` e `roundIcon`; `android-build.sh init` e `build` reaplicam após `init`
  fresco e quando `init` pula por `gen/android` existente; idempotente por hash.
- **A2 prova no APK:** manifesto final com `uses-permission ACCESS_LOCAL_NETWORK`,
  `roundIcon="@mipmap/ic_launcher_round"`, `targetSdk 37`, `usesCleartextTraffic=true`; dex contém
  os sinais do fluxo runtime (`ACCESS_LOCAL_NETWORK`, `requestPermissions`, `loadUrl`,
  `retryWebViewLoad`, `onWebViewCreate`); `android-verify.sh` PASS no APK novo e FAIL no APK 0.1.1.
- **A3 ícone:** `aapt2 dump resources` mostra `color/ic_launcher_background #ff0b1422`;
  `ic_launcher.xml` e `ic_launcher_round.xml` adaptativos válidos referenciando background/foreground;
  15 PNGs de mipmap + XMLs extraídos do APK conferem com `gen/android`; foreground sobre `#0B1422`.
- **A4 URL/APK/versão:** `ANIDECK_URLhttp://anideck.ravipc-cachy.local/` 1× em cada ABI; APK
  universal debug `arm64-v8a`+`x86_64`, package `com.ravileal.anideck`, `versionName 0.1.2`,
  `versionCode` coerente, minSdk 24; caminho/tamanho/sha256 medidos; cópia ignorada em
  `client/dist/`.
- **A5 qualidade:** `bash -n` nos scripts tocados; `git diff --check` limpo; `pnpm -s format:check`
  verde; `node scripts/gate.sh` `GATE: PASS`; `npm run test:url` verde.
- **A6 docs:** Result da spec 78, follow-up na spec 73, `client/README.md` e `TODO.md` atualizados
  com causa, correção, evidências, instruções de instalação/permissão e limitações.
- **A7 release:** commits explícitos, merge ff-only na `main`, push `origin main`, tag
  `client-v0.1.2` no commit publicado, prerelease com APK renomeado
  `AniDeck-0.1.2-android-debug.apk` + `.sha256`; `gh release view`/`git ls-remote` confirmam;
  releases/tags antigas intocadas; worktree/branch removidas; `pgrep -af qemu-system` vazio.

## Riscos / não medido

- Sem KVM, emulador TCG tem crash determinístico do renderer WebView (spec 73) e só há imagem API
  35; não será possível provar diálogo/reload em tela nem em aparelho real. A prova fica em
  conteúdo do APK/dex/manifest/recursos + revisão do fluxo; operador valida no celular.
- Android 16 retroportado pode não expor `ACCESS_LOCAL_NETWORK` em `PackageManager`; se não expor,
  o gate considera não suportado (comportamento antigo, sem quebrar). A detecção por
  `getPermissionInfo` mantém APIs antigas sem prompt.
- Ícone cacheado por launcher/file manager não é controlável pelo APK; release orienta
  desinstalar/reinstalar (ou limpar cache/reiniciar launcher) e o arquivo APK pode aparecer com
  ícone genérico conforme o gerenciador de arquivos.

## Result (executor, 2026-12-26)

Executado na worktree `/home/ravi/projects/.worktrees/anideck-android-local-network`, branch
`fix/android-local-network` sobre `2e61d1fd`; `gen/android` foi apagado e regenerado com
`android-build.sh init` + `build` usando `ANIDECK_URL=http://anideck.ravipc-cachy.local/`.

- **Causa medida no 0.1.1:** o manifest final já tinha `ACCESS_LOCAL_NETWORK` (via manifest debug do
  Tauri), mas o `MainActivity.kt` gerado só fazia `enableEdgeToEdge(); super.onCreate()` e o dex
  não tinha o fluxo de runtime; APK `targetSdk 37`, então a WebView falha com
  `ERR_LOCAL_NETWORK_PERMISSION_MISSING`. No ícone, `aapt2 dump resources` do 0.1.1 mostrava
  `color/ic_launcher_background = #ffffffff`, não existia
  `res/mipmap-anydpi-v26/ic_launcher_round.xml` nem `android:roundIcon` no manifest; o
  `android-icons.sh` copiava o XML branco emitido pelo `tauri icon` (a spec 77 registrou `#0B1422`
  mas o APK não o continha).
- **Correção no repo:** novo `client/android/MainActivity.kt.template` (request de
  `ACCESS_LOCAL_NETWORK`, gate `SDK_INT >= 37` ou `PackageManager.getPermissionInfo`, reload ao
  conceder/inclusive após Configurações, diálogo de negação com Abrir configurações/Tentar
  novamente/Fechar); novo `client/scripts/android-patch.sh` instala MainActivity e patcheia
  manifest (`uses-permission` + `roundIcon`) de forma idempotente; `client/scripts/android-icons.sh`
  deriva `#0B1422` do canto de `apps/web/public/brand/app-icon-512.png`, gera
  `mipmap-anydpi-v26/ic_launcher.xml` e `ic_launcher_round.xml` adaptativos e
  `values/ic_launcher_background.xml`; `client/scripts/android-build.sh` chama ícones + patch em
  `init` (inclusive ramo "já existe") e antes de todo `build`; novo `client/scripts/android-verify.sh`
  verifica `gen/android` ou APK. Versão `0.1.2` nos cinco arquivos do client.
- **Regressão:** `android-verify.sh` no APK real 0.1.1 (`client/dist` do repo principal) saiu 1 com
  9 falhas: versão, sem `roundIcon`, fundo `#ffffffff`, sem `ic_launcher_round.xml`, dex sem
  `ACCESS_LOCAL_NETWORK`, `retryWebViewLoad`, `showLocalNetworkPermissionDialog`,
  `requestLocalNetworkPermissionIfNeeded` e sem o texto do diálogo; no APK novo saiu 0
  (`APK PASS`). `gen/android` após `init` fresco: PASS, incluindo `android-patch.sh --check` da
  `MainActivity.kt` instalada contra o template. `android-icons.sh --desktop` passou sem `magick`
  no `PATH` (dependente só do ramo Android).
- **Idempotência:** `gen/android` apagado + `android-build.sh init` (success) + `build` (25 s) gerou
  APK; rodar `android-build.sh init` de novo com `gen/android` existente manteve hash agregado
  `09cc8e6a019c012c168f734669b3260dedbbbc5035a81088039bc029f2bf6137` dos arquivos patcheados antes
  e depois; patch reportou "já atualizado".
- **APK 0.1.2:** `client/dist/AniDeck-0.1.2-android-debug.apk`, **256.671.062 B**, sha256
  **`ffaa875141833bd18fea9c3d7748e57d35188381f04c4a70897d510cfe11df40`**; `aapt2 dump badging`:
  `com.ravileal.anideck`, versionCode `1002`, versionName `0.1.2`, compileSdk `37`, minSdk `24`,
  targetSdk `37`, ABIs `arm64-v8a`/`x86_64`, application-icon
  `res/mipmap-anydpi-v26/ic_launcher.xml`; manifest com `uses-permission
  android.permission.ACCESS_LOCAL_NETWORK`, `android:roundIcon=@0x7f0d0002`
  (`mipmap/ic_launcher_round` com XML anydpi-v26 + PNGs), `usesCleartextTraffic=true`; resources
  `color/ic_launcher_background = #ff0b1422`; `ic_launcher.xml` e `ic_launcher_round.xml` são
  `<adaptive-icon>` apontando `@0x7f050060` (`color/ic_launcher_background`) e `@0x7f0d0001`
  (`mipmap/ic_launcher_foreground`); foreground xxxhdpi 432×432 com canto `#0B1422`; libs
  `lib/arm64-v8a/libanideck_lib.so` 124.452.240 B e `lib/x86_64/libanideck_lib.so` 124.914.456 B;
  `ANIDECK_URLhttp://anideck.ravipc-cachy.local/` 1× em cada lib.
- **Validações:** `bash -n` nos 4 scripts Android exit 0; `git diff --check` limpo; `pnpm -s
  format:check` exit 0; `node scripts/gate.sh` `GATE: PASS` (8/10 steps; player-contract e visual
  pulados como padrão); `PATH="$HOME/.cargo/bin:$PATH" npm run test:url` 12 passed.
- **Limitação:** emulador não foi iniciado (sem KVM; crash determinístico do WebView/TCG da spec
  73); diálogo, reload em tela e ícone no launcher real não foram medidos em aparelho — prova é o
  conteúdo do APK (manifest/dex/recursos) e a revisão do fluxo; operador valida no celular e, se o
  launcher mantiver cache antigo, desinstala/reinstala 0.1.2.
- **Release confirmada:** merge ff-only `2e61d1fd..8ed2b63d` na `main`, push `origin main`, tag
  `client-v0.1.2` no commit `8ed2b63d7fdf7ada4f98b7c050271ebf9ba76ec0` (mesmo da `main` no
  `git ls-remote`), prerelease `https://github.com/ravileal/AniDeck/releases/tag/client-v0.1.2`
  com `AniDeck-0.1.2-android-debug.apk` (256.671.062 B, digest GitHub
  `sha256:ffaa875141833bd18fea9c3d7748e57d35188381f04c4a70897d510cfe11df40`) e
  `AniDeck-0.1.2-android-debug.apk.sha256`; `client-v0.1.0` (digest `51d9779b…`) e `client-v0.1.1`
  (digest `e499db32…`) inalterados; worktree/branch removidas; nenhum `qemu-system` rodando.
