# vendor/ — artefatos de terceiros versionados

## `liveplay-player-<versão>.tgz`

O pacote `@ravileal/liveplay-player`: a UI do player (liveplay) publicada como biblioteca
(`mount(container, options)` + `dist/player-ui.css`). É dependência do `apps/web` por caminho de
arquivo:

```json
"@ravileal/liveplay-player": "file:../../vendor/liveplay-player-0.1.0.tgz"
```

**Atualizar = colocar o tarball novo aqui e apontar o `pnpm add` para ele:**

```bash
cp /caminho/liveplay-player-0.2.0.tgz vendor/
pnpm add --filter @ravileal/anime-tracker-web "file:../../vendor/liveplay-player-0.2.0.tgz"
```

O nome do arquivo carrega a versão de propósito: o diff diz qual artefato está rodando, e dois
tarballs lado a lado contam a história de um upgrade (apague o antigo no mesmo commit).

Regras:

- **não editar** `dist/player-ui.js` nem `dist/player-ui.css` — são o contrato; um patch local
  desaparece no próximo `pnpm add` e ninguém descobre até a tela quebrar;
- a superfície usada pelo tracker está declarada em `apps/web/src/player/liveplay-player.d.ts`;
  promoção de API nova = atualizar esse `.d.ts` no mesmo commit do tarball;
- o contrato de UI (rotas, campos do `/playback`, quem roteia as teclas) está em
  `docs/contracts.md` §Playback → *Player UI library*.
