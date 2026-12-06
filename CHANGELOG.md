## [1.12.4](https://github.com/ravileal/anime-tracker/compare/v1.12.3...v1.12.4) (2026-12-06)

### Bug Fixes

* **tv:** show danger spinner during cancel confirmation ([28cdba2](https://github.com/ravileal/anime-tracker/commit/28cdba2816528666234734495cead264d359d54e))

## [1.12.3](https://github.com/ravileal/anime-tracker/compare/v1.12.2...v1.12.3) (2026-12-06)

### Bug Fixes

* **tv:** prioritize real download progress in episode status tag ([2b418d1](https://github.com/ravileal/anime-tracker/commit/2b418d1fdf665f357302e664fcfe854c5935b98a))
* **tv:** remove finished episode when cancel loses race ([b591fd8](https://github.com/ravileal/anime-tracker/commit/b591fd8340f527205d1525e846efabee1b5f20cc))

## [1.12.2](https://github.com/ravileal/anime-tracker/compare/v1.12.1...v1.12.2) (2026-12-06)

### Bug Fixes

* **tv:** block confirming clicks and move status tag below title ([f5341c1](https://github.com/ravileal/anime-tracker/commit/f5341c18f5a615baa70f21a44dc44a83e7ccf845))
* **tv:** keep cancel tag API within quality baseline ([fbb44c1](https://github.com/ravileal/anime-tracker/commit/fbb44c1229078ed6ba934ecedcf49ecc3998f688))
* **tv:** keep cancel tag API within quality baseline ([ac94e8c](https://github.com/ravileal/anime-tracker/commit/ac94e8ca75f5fe9324cca196a886b4c62b3d399c))
* **tv:** mark cancel confirmation as canceling ([363e1e5](https://github.com/ravileal/anime-tracker/commit/363e1e5886fcd119fd77c9935a45f52b2a36ef06))

## [1.12.1](https://github.com/ravileal/anime-tracker/compare/v1.12.0...v1.12.1) (2026-12-06)

### Bug Fixes

* **tv:** remove duplicate play corner on downloaded episodes ([de3597a](https://github.com/ravileal/anime-tracker/commit/de3597a6d601ec8b76d16210aa1edd689f3eb868))

## [1.12.0](https://github.com/ravileal/anime-tracker/compare/v1.11.1...v1.12.0) (2026-12-06)

### Features

* **db:** add libsql server driver option ([e73446b](https://github.com/ravileal/anime-tracker/commit/e73446b92915084860080253901390d5c7bf54f8))

### Bug Fixes

* **api:** remove unused db url import ([48ec4dc](https://github.com/ravileal/anime-tracker/commit/48ec4dc61b26c5e45423e1b3e160f85f431c83a0))
* **db:** compact libsql client to keep quality gate green ([59dd988](https://github.com/ravileal/anime-tracker/commit/59dd988a171733157c2cf50a20961e234372022f))
* **db:** restore resolveDatabaseUrl import ([739c234](https://github.com/ravileal/anime-tracker/commit/739c234c0a4c21407d0e8524bc015f152379cac7))
* **db:** simplify libsql wiring to satisfy quality gate ([a3091e2](https://github.com/ravileal/anime-tracker/commit/a3091e21bf8f6b350f437a987c3e9d6fa67e26cf))
* **db:** skip unsupported pragmas on remote libsql ([76ff8d7](https://github.com/ravileal/anime-tracker/commit/76ff8d73e10c4f86e61aa7d8931851a6fb1c79ca))
* **tv:** stabilize cancel flow and episode action feedback ([4067ddd](https://github.com/ravileal/anime-tracker/commit/4067dddd974d821afaf3c2bce63bf2d29cd9d0a3))

## [1.11.1](https://github.com/ravileal/anime-tracker/compare/v1.11.0...v1.11.1) (2026-12-06)

### Bug Fixes

* **api:** classify APP_VERSION in deployment env census ([3bb45da](https://github.com/ravileal/anime-tracker/commit/3bb45daa3a159a411d69eb392b1951b14588be24))
* **api:** remove unused import in version test ([cabdbdf](https://github.com/ravileal/anime-tracker/commit/cabdbdf5ffebf002494808e0d223c6c93f99221e))
* **api:** report release version in health ([2120f5d](https://github.com/ravileal/anime-tracker/commit/2120f5da2d1ab10005cd53f76b016abf79ace704))
* **api:** report release version in health ([4df97f7](https://github.com/ravileal/anime-tracker/commit/4df97f738e8d5fbefbaf0160676a6f2e5fb0b000))

## [1.11.0](https://github.com/ravileal/anime-tracker/compare/v1.10.0...v1.11.0) (2026-12-06)

### Features

* **tv:** play loading on download, cancel blocking (lane tv-card-loading) ([ca87cda](https://github.com/ravileal/anime-tracker/commit/ca87cda7294c23d9d26c40bd845d100476ff1573))
* **tv:** watched minutes on play orb while downloading (lane tv-watched-minutes) ([ce07cec](https://github.com/ravileal/anime-tracker/commit/ce07cec4ab455921d69ef75840982a544ab9b08e))

### Bug Fixes

* **tv:** drop null/undefined pendingAction from DownloadCorner busy (contract A1) ([2147cac](https://github.com/ravileal/anime-tracker/commit/2147cac1a7e4045837bbd90d0f74bc9714455232))

## [1.10.0](https://github.com/ravileal/anime-tracker/compare/v1.9.0...v1.10.0) (2026-12-05)

### Features

* **progress:** require 10 s of playback before recording progress ([c686290](https://github.com/ravileal/anime-tracker/commit/c6862900bdf137e8030c2af267ea86cd84e6c1b2))
* **tv:** failure is retry + info, monitor future episodes ([44edffe](https://github.com/ravileal/anime-tracker/commit/44edffea1a6a72dc23523ec3787b90e418bd8422))
* **tv:** paint one status tag per card and pin fresh data after a delete ([162d472](https://github.com/ravileal/anime-tracker/commit/162d4722ce3d35a349c454f3c433ddb2de293a62))
* **tv:** wait for watch-while-downloading by progress, not total time ([9882f17](https://github.com/ravileal/anime-tracker/commit/9882f17a9409ca2d1fa12a6e7651273f6629c80f))

### Bug Fixes

* **api:** purge every fact of a deleted episode file ([75d8701](https://github.com/ravileal/anime-tracker/commit/75d87010f8db39472011a37b76859b5d0724193d))
* **api:** scope watched reset to the episode file delete ([3896403](https://github.com/ravileal/anime-tracker/commit/3896403bfe9f93ee4c0cdf11bcb4bec352823ac3))
* **tv:** one retry per row, and prove the cancel corner keeps focus ([59667e7](https://github.com/ravileal/anime-tracker/commit/59667e7e3ea5b6233021b4170fad45b56b9b9f4d))
* **tv:** speak the removal once in the status tag and tighten its proof ([00f6aa8](https://github.com/ravileal/anime-tracker/commit/00f6aa8021deba601a79b25628d1ea89fe8365cb)), closes [#0b1422](https://github.com/ravileal/anime-tracker/issues/0b1422) [#eaf0f8](https://github.com/ravileal/anime-tracker/issues/eaf0f8) [#9fb4cd](https://github.com/ravileal/anime-tracker/issues/9fb4cd) [#00c9a7](https://github.com/ravileal/anime-tracker/issues/00c9a7) [#f87171](https://github.com/ravileal/anime-tracker/issues/f87171)

## [1.9.0](https://github.com/ravileal/anime-tracker/compare/v1.8.0...v1.9.0) (2026-12-05)

### Features

* **tv:** route failed stills to the dialog and paint waits on their controls ([fefa0b9](https://github.com/ravileal/anime-tracker/commit/fefa0b9d6e157598398c78bed8921defe106df7d))
* **tv:** spin the download corner while the queue answers ([13baa13](https://github.com/ravileal/anime-tracker/commit/13baa13066391091de50155df28edc548c9c3634))

### Bug Fixes

* **tv:** align the importing card and guard the dialog focus on resize ([b4df6ad](https://github.com/ravileal/anime-tracker/commit/b4df6adab5d5a5b2445516f106675c8e32699083))
* **tv:** keep the busy frame after the trash focus rule ([cce0de5](https://github.com/ravileal/anime-tracker/commit/cce0de5363b2536579ca9e9d3eebb696d74cf7d3))
* **tv:** queue the retry without playing and let the dialog keep the focus ([a1954e2](https://github.com/ravileal/anime-tracker/commit/a1954e2e8839566767f614b1641a138d4cd1e2a5))
* **tv:** retry a failed download for real and reach it from the remote ([f1f7144](https://github.com/ravileal/anime-tracker/commit/f1f7144405a0891a393dc5564a31825ebc40f6b9))

## [1.8.0](https://github.com/ravileal/anime-tracker/compare/v1.7.1...v1.8.0) (2026-12-05)

### Features

* **web:** drop the removed mark, the mid-flight legends and the modal retry ([4520638](https://github.com/ravileal/anime-tracker/commit/4520638a637b0df311e87ef7abc3ed7c9bf9809a))
* **web:** orbit a dot on the download ring while the transfer moves ([490b5cc](https://github.com/ravileal/anime-tracker/commit/490b5ccc239183d74ddebf22187a5edde95e1fbd))

## [1.7.1](https://github.com/ravileal/anime-tracker/compare/v1.7.0...v1.7.1) (2026-12-05)

### Bug Fixes

* **tv:** give the corner info button its own class, freeing the panel ([e13f542](https://github.com/ravileal/anime-tracker/commit/e13f5421061d0881f8d36a8b26d7daf6c2526d4c))
* **web:** repaint the open series from the queue stream, coalesced ([694c14c](https://github.com/ravileal/anime-tracker/commit/694c14c729f074422c74f64885d6e455a01b852c))

## [1.7.0](https://github.com/ravileal/anime-tracker/compare/v1.6.0...v1.7.0) (2026-12-05)

### Features

* **web:** cover the episode row across variants, a11y and errors ([53d031b](https://github.com/ravileal/anime-tracker/commit/53d031b44a1efc36f3bf0424d52291c3e3e83785))

## [1.6.0](https://github.com/ravileal/anime-tracker/compare/v1.5.1...v1.6.0) (2026-12-05)

### Features

* **queue:** dismiss a failed row instead of leaving it stuck forever ([c91b4d7](https://github.com/ravileal/anime-tracker/commit/c91b4d7bf2497b8292dcc747562f2ef1bcac5d0a))

## [1.5.1](https://github.com/ravileal/anime-tracker/compare/v1.5.0...v1.5.1) (2026-12-05)

### Bug Fixes

* **web:** read the episode row from the client phase, not the queue state ([2062bab](https://github.com/ravileal/anime-tracker/commit/2062bab85c9178dcf19933164f389351bfda8dd0))

## [1.5.0](https://github.com/ravileal/anime-tracker/compare/v1.4.0...v1.5.0) (2026-12-05)

### Features

* **queue:** fail the row whose torrent is no longer in the client ([280d1c1](https://github.com/ravileal/anime-tracker/commit/280d1c106a2b8a93ce2976f60e2252a91e8bb602))

### Bug Fixes

* **api:** keep the test gate green under four parallel Nx projects ([09f7b92](https://github.com/ravileal/anime-tracker/commit/09f7b9287229007dcd0d9a1c0d3bed02b694844d))

## [1.4.0](https://github.com/ravileal/anime-tracker/compare/v1.3.0...v1.4.0) (2026-12-05)

### Features

* **gate:** check the twelve-item conformance table ([5d747d9](https://github.com/ravileal/anime-tracker/commit/5d747d9e2d025af873ff1873994e84d3f6d0a964))
* **queue:** show which episodes are waiting, and let them jump the line ([99194a1](https://github.com/ravileal/anime-tracker/commit/99194a1caf2d7e8c56de94d7330963decea8cb34))
* **series:** give the failure modal the retry its own text promises ([240a186](https://github.com/ravileal/anime-tracker/commit/240a186c6875224186c8c4e060d99430f3241167))

## [1.3.0](https://github.com/ravileal/anime-tracker/compare/v1.2.4...v1.3.0) (2026-12-05)

### Features

* **series:** show download progress, preparing and failure states ([d94246f](https://github.com/ravileal/anime-tracker/commit/d94246f7238500d9fc08af384cca282a7563d7a3))

## [1.2.4](https://github.com/ravileal/anime-tracker/compare/v1.2.3...v1.2.4) (2026-12-04)

### Bug Fixes

* **series:** delete both origins, and stop rescanning an emptied folder into a series ([0559582](https://github.com/ravileal/anime-tracker/commit/05595820c8765b2d5f6764d1af83486bba0e5863))

## [1.2.3](https://github.com/ravileal/anime-tracker/compare/v1.2.2...v1.2.3) (2026-12-04)

### Bug Fixes

* **tv:** drop the exit button and leave Voltar as the way out ([f992e67](https://github.com/ravileal/anime-tracker/commit/f992e67f0a060303dd70a2f0abb649b825da8d48))

## [1.2.2](https://github.com/ravileal/anime-tracker/compare/v1.2.1...v1.2.2) (2026-12-04)

### Bug Fixes

* **series:** drop the empty release column and show the air date in Tokyo time ([f23962c](https://github.com/ravileal/anime-tracker/commit/f23962cf4fb2f4c90f997022a93e4bf0e56d9ff4))

## [1.2.1](https://github.com/ravileal/anime-tracker/compare/v1.2.0...v1.2.1) (2026-12-04)

### Bug Fixes

* **library:** let the clock keep its digits on a narrow card ([91c686d](https://github.com/ravileal/anime-tracker/commit/91c686deb71d0931254628119eacae19e5cf602e))
* **tv:** keep the way out above the player surface ([0af0444](https://github.com/ravileal/anime-tracker/commit/0af0444edabf78e83e8bf24ff33d18debb4d0349))

## [1.2.0](https://github.com/ravileal/anime-tracker/compare/v1.1.0...v1.2.0) (2026-12-04)

### Features

* **library:** adopt what the folder already has when the stack boots ([a1ed2ad](https://github.com/ravileal/anime-tracker/commit/a1ed2adf7a26a73d891df85bb8f6b77ed768ccb5))

### Bug Fixes

* **player:** stop calling a subtitle missing while it is still being looked up ([59c67d1](https://github.com/ravileal/anime-tracker/commit/59c67d1646fa7c39e692894da9fbbdefb0d7ddb9))
* **queue:** only claim a download when bytes are actually moving ([bdb7b12](https://github.com/ravileal/anime-tracker/commit/bdb7b12b93e9db2de987f4a754e5c6afe05457fd))

## [1.1.0](https://github.com/ravileal/anime-tracker/compare/v1.0.3...v1.1.0) (2026-12-04)

### Features

* **player:** vendor liveplay 0.6.3 and meter the caption while the file downloads ([666fe98](https://github.com/ravileal/anime-tracker/commit/666fe985a3ddf484236ccf0c6ba661593d1c9da8))

## [1.0.3](https://github.com/ravileal/anime-tracker/compare/v1.0.2...v1.0.3) (2026-12-04)

### Bug Fixes

* **player:** put the player token on every proxied hop ([ceb0bea](https://github.com/ravileal/anime-tracker/commit/ceb0bea8ade413822d35f26ce4e62af298fb877c))

## [1.0.2](https://github.com/ravileal/anime-tracker/compare/v1.0.1...v1.0.2) (2026-12-04)

### Bug Fixes

* **player:** serve the stream from the app origin and fail loudly when it cannot load ([f9d20b6](https://github.com/ravileal/anime-tracker/commit/f9d20b6bdb63bc73304a30dd93667562d40ff8d3))
* **season:** clamp the card text column and settle the gate the UI lanes left ([018bdcb](https://github.com/ravileal/anime-tracker/commit/018bdcbe850aef1210d1b87fb3848522e989c4ed))
* **tv:** centre the episode band on the series screen ([996498a](https://github.com/ravileal/anime-tracker/commit/996498a9da68cd94867d41b5bd3b8f725073d697))
* **web:** one library list, one search, and a search that owns the screen ([3a80c7b](https://github.com/ravileal/anime-tracker/commit/3a80c7bf3f1e7745988a3a574d9b806b84a66583))

## [1.0.1](https://github.com/ravileal/anime-tracker/compare/v1.0.0...v1.0.1) (2026-12-04)

### Bug Fixes

* **library-scan:** read the episode after the separator, never the title's number ([9b5291c](https://github.com/ravileal/anime-tracker/commit/9b5291c5d288f4579964e04398bac7ee67abaa17))

## 1.0.0 (2026-12-04)

### Features

* add api, web and library project skeletons ([660be7a](https://github.com/ravileal/anime-tracker/commit/660be7a9114682bfa987beb8e59590d92f4f9332))
* **api,web:** preview the episode the automatic download would grab (t14.2) ([235a56e](https://github.com/ravileal/anime-tracker/commit/235a56efdd916a20f4d2d0e9c89e23bc43785f42))
* **api:** add anilist client with cache and rate-limit guard ([fb16a4e](https://github.com/ravileal/anime-tracker/commit/fb16a4ece7e33544cc0f9d3e185c70aab27d50dd))
* **api:** add the grab endpoint for queued releases ([cdcc5ba](https://github.com/ravileal/anime-tracker/commit/cdcc5bad194f81ade8b2f8d06dc0a8890fa9f955))
* **api:** add typed config, health/config routes and single-ingress static serving ([9f96217](https://github.com/ravileal/anime-tracker/commit/9f96217a1c1e108d7885762d1de8532c808488a6))
* **api:** adopt existing library folders as series ([992da81](https://github.com/ravileal/anime-tracker/commit/992da8127c35b4b96948222d738cfff27212540b))
* **api:** an unaired episode is not ready to download (T23.2) ([519f191](https://github.com/ravileal/anime-tracker/commit/519f19168c5eced8ec99bcefeacc98d48ad16008))
* **api:** an unaired episode is not ready to download (T23.2) ([86aaa88](https://github.com/ravileal/anime-tracker/commit/86aaa88d814a5526af4671df8b8ccef93dba9984))
* **api:** cancel removes only the files its own row imported ([3cfb470](https://github.com/ravileal/anime-tracker/commit/3cfb4705bbe35f5a1d880159c8f28fadf100005d))
* **api:** carry the imported files and the translation on the queue row ([31c3133](https://github.com/ravileal/anime-tracker/commit/31c31331de2d9226b2b66ef43b59eb1edb17b1d3))
* **api:** derive airing state ([9983956](https://github.com/ravileal/anime-tracker/commit/9983956c290f9fe3348e7d64c604addfb811301b))
* **api:** derive airing state from AniList (T10.1) ([e2b1d91](https://github.com/ravileal/anime-tracker/commit/e2b1d910aff2175e62fc90fd5246c2a7baf8c579))
* **api:** drive the torrent watchdog from a hub activity ([a07f295](https://github.com/ravileal/anime-tracker/commit/a07f29586e084e0b10b0e64b45fc9b39439598c5))
* **api:** make the rules preview the download's own ranking (t15.2) ([5099051](https://github.com/ravileal/anime-tracker/commit/509905151a06bb1dcd7721d9f38bb33520dcd5c5))
* **api:** never offer a release nobody seeds (T23.1) ([de6ae68](https://github.com/ravileal/anime-tracker/commit/de6ae68484595049856c5560c70e6291b3476560))
* **api:** never offer a release nobody seeds (T23.1) ([87580d2](https://github.com/ravileal/anime-tracker/commit/87580d2952d06b3cb1017bee4ef53052aa52e2d0))
* **api:** probe a stalled torrent and swap it for the next candidate (T28.3) ([13b6d51](https://github.com/ravileal/anime-tracker/commit/13b6d5113533d5ad946ac45ef4ac52d73058b9ee))
* **api:** publish a pack-aware torrent_action on file.removed ([4137dbb](https://github.com/ravileal/anime-tracker/commit/4137dbbdcd339ea784649c817a19ded9f00514d4))
* **api:** queue progress SSE relay of the hub download.progress topic (T24.1) ([4989b2e](https://github.com/ravileal/anime-tracker/commit/4989b2eb376ac473afc7525410897c7078675164))
* **api:** rank releases by subtitle language first ([251f382](https://github.com/ravileal/anime-tracker/commit/251f382e5ee4887f34fbbfc3c9d947a47258ebbb))
* **api:** record queue removals and add refresh/file-delete routes (T25.1) ([ad05818](https://github.com/ravileal/anime-tracker/commit/ad05818695178a684e030ecb5f41a20903eeb1de))
* **api:** scan airing series and report due episodes (T10.2) ([0c0b1b3](https://github.com/ravileal/anime-tracker/commit/0c0b1b349036f17e7d177cb2e116578b1e9dfc4a))
* **api:** search the indexers when a preview finds an empty series (t14.3) ([aeec7ac](https://github.com/ravileal/anime-tracker/commit/aeec7ac4ab5391884731b3e1efccec3a1c295508))
* **contracts:** fingerprint the external feeds and alarm on shape changes ([7ba8b09](https://github.com/ravileal/anime-tracker/commit/7ba8b0938be6be6c479b3af5ddde822c3dd2b8b2))
* **contracts:** pin the hub wire and the event topology ([347e085](https://github.com/ravileal/anime-tracker/commit/347e0857f6ff3d9116770a653821a78b391be22f))
* **contracts:** pin the player payloads on both sides ([6b3dc36](https://github.com/ravileal/anime-tracker/commit/6b3dc36a5d6aa022d46e9df972de546fb0d23509))
* **contracts:** pin the queue item body with one fixture both sides read ([753df7d](https://github.com/ravileal/anime-tracker/commit/753df7d7e66f4df78ba1adde7838bafc6da0a38a))
* **contracts:** pin the queue stream frames with one fixture ([23715a0](https://github.com/ravileal/anime-tracker/commit/23715a0917a84cd6bd3972dd5e0a32801ffb2853))
* **db:** add knex schema, migrations and repository ports ([ef41bf7](https://github.com/ravileal/anime-tracker/commit/ef41bf706763494884e2f480ed81ea1cf03fc458))
* **domain:** add entities, queue state machine and completion guard ([b357c9a](https://github.com/ravileal/anime-tracker/commit/b357c9a2a951e347d77e9e1eba43de3bb08f04c3))
* **gate:** make the player contract check able to fail ([c016f55](https://github.com/ravileal/anime-tracker/commit/c016f55667ba89d36b8c7f468bee0663eb827b27))
* **gate:** run the contract meters in the gate and ratchet the drift baseline ([d4c9dd8](https://github.com/ravileal/anime-tracker/commit/d4c9dd84ed11ed79712e7e5878c5bdc89f745582))
* **importer:** publish one media.imported per imported file (T13.1) ([1d4c170](https://github.com/ravileal/anime-tracker/commit/1d4c170accd7227647e076566360425912eafa45))
* **indexers,api,web:** name the rule source per card and fit rows inside (t13.6) ([579bd3a](https://github.com/ravileal/anime-tracker/commit/579bd3a44f087d7f53bc53f42e2c8f3b0b294e6d))
* **indexers,api,web:** read the torrent page for the subtitle criterion (t14.1) ([38f0ad6](https://github.com/ravileal/anime-tracker/commit/38f0ad675c71e2ebc22c139be01f7fb54b6ce4da))
* **indexers,api,web:** ship the scoring policy and block releases without subtitles (t13.5) ([e04f354](https://github.com/ravileal/anime-tracker/commit/e04f3541cc901e90f78954066ee5a77c1d436285))
* **indexers,api:** unblock pack downloads, keep the pack a ranking signal ([2242489](https://github.com/ravileal/anime-tracker/commit/2242489b302ac45dfd53ce3478c57c5d78bf8e0c))
* **indexers:** add Nyaa and TokyoTosho adapters behind an adapter registry ([83681cb](https://github.com/ravileal/anime-tracker/commit/83681cb437e2326f3d9c407f0d782b47924fec93))
* **indexers:** add the indexer port, shared HTTP client and an RSS reader ([3c14626](https://github.com/ravileal/anime-tracker/commit/3c14626b832e818811b46b3e9ea6e6f25b76eeaf))
* **indexers:** count Portuguese audio as a PT-BR language signal ([ca8fefe](https://github.com/ravileal/anime-tracker/commit/ca8fefe77c47b4a211dfda1e665dbbb06d0945fa))
* **indexers:** treat preferPtbr as a score signal, never a download gate ([617c04d](https://github.com/ravileal/anime-tracker/commit/617c04da3d69d95f82018562c08663225cb466e0))
* **infra:** sandbox executor image build + TRANSMISSION_URL for the hub ([9133ce4](https://github.com/ravileal/anime-tracker/commit/9133ce4127a048e825d15fb77c36b97208d01985))
* **library:** register the files that are already on disk ([93a218e](https://github.com/ravileal/anime-tracker/commit/93a218ef2f4b8944feed41d5835fac5fa827ad25))
* play a downloading episode with live PT-BR subtitles ([9ca62e9](https://github.com/ravileal/anime-tracker/commit/9ca62e97fd68ff3041a870d2b13deab3f687b7ee))
* play a library file and a TV shelf for the remote ([4234a06](https://github.com/ravileal/anime-tracker/commit/4234a06c631804e52aec63983bcc2e5960b25c7f))
* **queue:** let the stream own the queue rows and their progress ([fb857a7](https://github.com/ravileal/anime-tracker/commit/fb857a723fe3032eac1b8d3953d7491f15cfb9f3))
* **queue:** make a user cancel its own terminal state ([dad68c3](https://github.com/ravileal/anime-tracker/commit/dad68c3d2e994bc8d3aba48a37aa357aa7e13b17))
* **queue:** probe the whole pass in one torrent-health batch ([32fe692](https://github.com/ravileal/anime-tracker/commit/32fe69216ddaaf91e4109cdbf6a28de617d14556))
* read the multi-titled pages when the ranking has no PT-BR ([d654ffd](https://github.com/ravileal/anime-tracker/commit/d654ffd2a7dfda69d705a90a8a1f08f14ee176ef))
* **sandbox:** forward the anime download dir and label to the executor ([c609c0b](https://github.com/ravileal/anime-tracker/commit/c609c0baa7d2b69e4d1b786fa9cd08e21e5db0c1))
* **sandbox:** resolve the commands directory instead of baking scripts into the image ([2238ffe](https://github.com/ravileal/anime-tracker/commit/2238ffeb884c376161abb9a1d4fc8dd5c0c126f1))
* **sandbox:** run jellyfin and the subtitle translator on media.imported ([6db57c4](https://github.com/ravileal/anime-tracker/commit/6db57c42ea008d550c0ef019f4ccadc682beb388))
* **sandbox:** run the player next to the queue ([9b9bfe0](https://github.com/ravileal/anime-tracker/commit/9b9bfe0683ef789dffe82a5aec7924cc90eddf0a))
* **sandbox:** sample download progress every 15 s ([c3d6c51](https://github.com/ravileal/anime-tracker/commit/c3d6c516443591b28dd5b234caa5275feb18fe0c))
* **sandbox:** schedule the airing scan ([184379c](https://github.com/ravileal/anime-tracker/commit/184379ca30f81f014d05d3feec6214d33935a230))
* **sandbox:** schedule the airing scan (T10.3) ([26cb6b6](https://github.com/ravileal/anime-tracker/commit/26cb6b6d619731ab5c2e0a7e0b895b26695f7dd5))
* **sandbox:** verify the executor image carries every declared command ([289ba0a](https://github.com/ravileal/anime-tracker/commit/289ba0a85361a027684a22fabf2372fad4b21e7b))
* **scoring:** score leads the ranking, evidence is bought for the first place only (T34.1) ([ef4e117](https://github.com/ravileal/anime-tracker/commit/ef4e117e1b96ece72a4a153f000a73f3d5f344c5))
* **scripts:** implement the live indexer probe ([3f9428a](https://github.com/ravileal/anime-tracker/commit/3f9428af2641f35d6bc2e479589e3a4c2e3a4787))
* **scripts:** report change coupling from git history ([7b3a32d](https://github.com/ravileal/anime-tracker/commit/7b3a32d3ffee5b8654724ecad9069f43a7d7539c))
* search multi-sub releases and order the feed answer by seeders ([2074dfd](https://github.com/ravileal/anime-tracker/commit/2074dfdb4f8e38fed4c1f5018543e544e1a61464))
* **tv:** a ten-foot home and series screen that remember where you stopped ([e0c7018](https://github.com/ravileal/anime-tracker/commit/e0c7018281e81eb878b0ab98c869ba5ed3c5bece))
* **tv:** every section a grid, quieter states, and play-while-downloading that works ([f2ab533](https://github.com/ravileal/anime-tracker/commit/f2ab5339b9007d45f5f68f20eeb64558e7bb5ee0))
* **tv:** give the season page a remote ring over tabs, wall and pager ([4628375](https://github.com/ravileal/anime-tracker/commit/46283756943c4eeb49b56019f89e1c0f367d1385))
* **tv:** play inside the app with the player library, no iframe and no navigation ([7620156](https://github.com/ravileal/anime-tracker/commit/7620156644c42037c27cce670821f3906055ef8c))
* **tv:** series screen and a focus that survives the trip to the player ([990a0fc](https://github.com/ravileal/anime-tracker/commit/990a0fcdd9e339b573d268d1d52d5cc8055940bb))
* **tv:** the watch wait rides the queue stream instead of a 4 s poll ([116ca81](https://github.com/ravileal/anime-tracker/commit/116ca814ac9f36b3d2106b7cd413c950276b2d02))
* **web:** adopt the gallery home screen from the kit ([7067db6](https://github.com/ravileal/anime-tracker/commit/7067db6aeaa2ebfcb8f132fc978b3229c6b192bc))
* **web:** align library to ui 1.2.0 ([b566623](https://github.com/ravileal/anime-tracker/commit/b566623df68279ded08789104ffa6b0e8a1973d5))
* **web:** draw the scoring row actions as icons (t13.7) ([ea8b25b](https://github.com/ravileal/anime-tracker/commit/ea8b25b14d3256597999ede1c8bbeb8df3a269bb))
* **web:** fit six covers per row like the mockup ([49f8342](https://github.com/ravileal/anime-tracker/commit/49f8342183465b8ed2ddb98e565af1ff16ae2adc))
* **web:** give continue-watching a real primary action ([503520d](https://github.com/ravileal/anime-tracker/commit/503520de26afb353b5a754b888b1ad7b83ff5092))
* **web:** give the gallery the kit's cover corner and icon toolbar ([5432f40](https://github.com/ravileal/anime-tracker/commit/5432f403606af48c47177d0b6e4e27bd048e08f2))
* **web:** give the library a counted header and status filters ([17f20ab](https://github.com/ravileal/anime-tracker/commit/17f20abc5e17f6691e73e51301994050e97800cb))
* **web:** library card on the kit Item, @ravileal/ui 1.0.2 ([d82310c](https://github.com/ravileal/anime-tracker/commit/d82310ca2cedb2c973c479f33df1212f0c5b322e))
* **web:** live download progress on the queue row (T24.1) ([2a32d9b](https://github.com/ravileal/anime-tracker/commit/2a32d9bff5615406fc171def69f77d0c27e17959))
* **web:** make the library card a mode dialog instead of a switch ([7f84185](https://github.com/ravileal/anime-tracker/commit/7f841850b47e8f3338f1e19a2e3ebe36362e3800))
* **web:** match the gallery reference without an adaptive mode ([5d01ac1](https://github.com/ravileal/anime-tracker/commit/5d01ac118a42710d1c8a0ac72aa49e4a90c7d6c3))
* **web:** match the header type scale and controls to the mockup ([ab66289](https://github.com/ravileal/anime-tracker/commit/ab662893b543395c2acd4d8d957bfb6e24d5adc8))
* **web:** match the resume card to the approved mockup ([0535692](https://github.com/ravileal/anime-tracker/commit/05356926ed74aa275aba10cbb0282c9022f91de9))
* **web:** mirror the series fields the api always sends ([d2a826f](https://github.com/ravileal/anime-tracker/commit/d2a826f2b3a2a47c621becf6081dbb14bc8380c4))
* **web:** offer only Grade and Lista and adapt the list rows ([ab1d519](https://github.com/ravileal/anime-tracker/commit/ab1d519b4a91800161841016744bb3ac595245e7))
* **web:** put the search in the library header and title the shelf ([aba55db](https://github.com/ravileal/anime-tracker/commit/aba55db77864de20428ec00df78adf90e87a9107))
* **web:** read the queue row as one download (T26.2) ([a752674](https://github.com/ravileal/anime-tracker/commit/a752674ea56c6eff9e17fc2313333027c4075338))
* **web:** show one score, a linked title and the pack file in the preview (T15.3) ([2b4e22f](https://github.com/ravileal/anime-tracker/commit/2b4e22f1be4b77bffa6b55a02bd8e6c5aaeb01de))
* **web:** show the removed-files state the api already reports ([128c078](https://github.com/ravileal/anime-tracker/commit/128c078cbf01111d1e58996a108f14ecc45b9366))
* **web:** show the torrent swap reason and chain history on the queue ([c9bb774](https://github.com/ravileal/anime-tracker/commit/c9bb774847d6367f2a292451b2845a1d90e86fe7))
* **web:** show the translation share on the queue chip ([fe9a143](https://github.com/ravileal/anime-tracker/commit/fe9a1437ec3088665eafac490394214eb3216e36))
* **web:** size the resume cards like the approved mockup ([74b9875](https://github.com/ravileal/anime-tracker/commit/74b98754f5e6b7d8780236c83757ba53e59a5017))
* **web:** tell a finished anime from an airing one on the series screen ([a1e1cdf](https://github.com/ravileal/anime-tracker/commit/a1e1cdf32e1ee6d602b279ca28db16b9f7030578))
* **web:** title the season strip at the section size ([1f12586](https://github.com/ravileal/anime-tracker/commit/1f1258668952b86390685289e08e404889d3ea36))
* **web:** type the rules preview as the download decision (T15.3) ([be8f156](https://github.com/ravileal/anime-tracker/commit/be8f15684af259ab516df0698c52a7de4d4c02d3))
* **web:** use the kit media card and item grid in the library ([5907353](https://github.com/ravileal/anime-tracker/commit/5907353ef6e4636fb88987aea059ad40564803bf))
* **web:** widen the library grid and turn the season list into a strip ([17b1978](https://github.com/ravileal/anime-tracker/commit/17b1978398ee3a38d7cdc37279293e3ac5623660))

### Bug Fixes

* **api,indexers:** score the rules preview with the feed's own rule (t14.2) ([1f31235](https://github.com/ravileal/anime-tracker/commit/1f312351e3e774dd33f91e7766599c053220f728))
* **api,web:** a finished series has every episode released ([0305af9](https://github.com/ravileal/anime-tracker/commit/0305af92c8e06d5d5949c6b1dc26270bfa70f790))
* **api:** adopt an already-queued candidate into the swap chain ([ce4a3e7](https://github.com/ravileal/anime-tracker/commit/ce4a3e7b3d1c6c6f2274103efb5a4c4b774364b7))
* **api:** claim a multi-episode pack once and cover its episodes ([457a216](https://github.com/ravileal/anime-tracker/commit/457a21607a0317412b92c27b0e2ad43227f5c58f))
* **api:** compile the api from the repo root in every build recipe ([011618d](https://github.com/ravileal/anime-tracker/commit/011618d23a36417f30d2a822cb91b0c698b44385))
* **api:** derive the premiere instant of an announced series ([34987d9](https://github.com/ravileal/anime-tracker/commit/34987d935e3a69247e05bc9f6fa2effb646fe830))
* **api:** drop the duplicate transmission url in the download-all fixture ([89c7caf](https://github.com/ravileal/anime-tracker/commit/89c7caf0208ea43759b693020b4ff946db5739b8))
* **api:** give the download-all fixture the T9.20 transmissionUrl ([78db2e4](https://github.com/ravileal/anime-tracker/commit/78db2e475ac3f9ac1d2a82c541cd5c59e4a35008))
* **api:** price coverage with the running rule (T18.7) ([92109d0](https://github.com/ravileal/anime-tracker/commit/92109d014900964757c678cdf4faef369d87d748))
* **api:** put the web bundle at /web and keep the dev volume writable ([ee7d2dd](https://github.com/ravileal/anime-tracker/commit/ee7d2dd880686f76931d541baf78d89494daac68))
* **api:** record the torrent's own file name, the only key a keep can unselect ([e34ed25](https://github.com/ravileal/anime-tracker/commit/e34ed25359af06783a3b4bd3d70f1b5cd60192cb))
* **api:** register the grab provider in the airing module ([45c9512](https://github.com/ravileal/anime-tracker/commit/45c9512af90b78fd81208874bb83cf0571d75f89))
* **api:** register the queue stream route before the queue :id route ([29bf835](https://github.com/ravileal/anime-tracker/commit/29bf835a1bcc0666f21ab98d1429e22499bfc044))
* **api:** remove a series' torrents when its files are deleted (T25.2) ([2e8e03c](https://github.com/ravileal/anime-tracker/commit/2e8e03ca1d512b670b2f72b590f53b2a30aa1ed4))
* **api:** report a refused library path instead of an outage ([67f6ea9](https://github.com/ravileal/anime-tracker/commit/67f6ea987ed30e33b5762ad829db19dd5d32680f))
* **api:** show the pack fallback beside the grab's pick (t15 merge) ([61ea955](https://github.com/ravileal/anime-tracker/commit/61ea9554ade8fe567ef0e45429ecde804958cd29))
* **api:** stop advertising files the probe cannot vouch for ([f104a08](https://github.com/ravileal/anime-tracker/commit/f104a089cd45e34a71ba27e2d82abf29a6d80f02))
* **ci:** unblock the secret scan, the format job and the release workflow ([fa0976c](https://github.com/ravileal/anime-tracker/commit/fa0976ced533f7f5915345c500728e49f317a70e))
* **config:** let the api see the deployment switches it depends on ([d7ce8a7](https://github.com/ravileal/anime-tracker/commit/d7ce8a7c915f48b00c46ba49098a10191e0f3ded))
* **contracts:** declare the field the subtitle event is anchored on ([39d5161](https://github.com/ravileal/anime-tracker/commit/39d5161adb2f94b60c7173e1f4457883a8773dca))
* **deps:** close the blocking advisories and the preview flake ([928e18c](https://github.com/ravileal/anime-tracker/commit/928e18c6eee8909a0f83cd8bcc4e03866de24e2e))
* **e2e:** authenticate to jellyfin 12 and clear the in-flight episode 2 ([9ea96e7](https://github.com/ravileal/anime-tracker/commit/9ea96e70961b21b46bc2adced4ea14ae45394e2e))
* **indexers,api:** read a film marker and a dub list honestly (t15 merge) ([8dceea9](https://github.com/ravileal/anime-tracker/commit/8dceea97f58c3cf637a1c09fcff08f9b4281aabb))
* **indexers:** count only the languages a subtitle clause names ([bfe8ea9](https://github.com/ravileal/anime-tracker/commit/bfe8ea9a98afd7cc8db2941678424cdc3b769960))
* **indexers:** count only the languages a subtitle clause names ([44b8c85](https://github.com/ravileal/anime-tracker/commit/44b8c8536b337342b9d4c960494f94cb3f363d3f))
* **indexers:** make the parse spell out subs and episodes, not infer them (t15.1) ([1f12484](https://github.com/ravileal/anime-tracker/commit/1f124843a6584acb3200c545e53faaab6c384661))
* **indexers:** read an unnumbered release as the season pack it is ([256d557](https://github.com/ravileal/anime-tracker/commit/256d557a4e8650e535488e1c39e47c15c02eae4b))
* **indexers:** reject a spinoff that appends its own title to the alias (t15.1) ([7357ea4](https://github.com/ravileal/anime-tracker/commit/7357ea4ba5b4e2c32052393288c05878cfe4b33f))
* **indexers:** search the season term so PT-BR packs are reachable (t15.1) ([d34afaf](https://github.com/ravileal/anime-tracker/commit/d34afaf8f7dae46ee080d9301c08b6beb1e93165))
* **player:** follow the host the api was reached on ([4c3e394](https://github.com/ravileal/anime-tracker/commit/4c3e39469b49aca61dfb71c7e7c32afaff091d9d))
* rank search by typed word prefix ([5c37229](https://github.com/ravileal/anime-tracker/commit/5c3722995c37ac869225d6d32eb31a17617631c8))
* **release:** pin the changelog preset to the writer the generator ships ([2ffe038](https://github.com/ravileal/anime-tracker/commit/2ffe03846a2693ddb2f0a5c0c75ff4ec94de1444))
* **releases:** search every alias and merge the answers ([caad046](https://github.com/ravileal/anime-tracker/commit/caad046bf5f30a11135ebad78ebd90c1e02cc67f))
* **releases:** search every alias and merge the answers ([16b2686](https://github.com/ravileal/anime-tracker/commit/16b2686d013fbe4adb29500907c55f3ff9cac823))
* **sandbox:** ask the executor image what it dispatches instead of matching .sh/.py ([047f82b](https://github.com/ravileal/anime-tracker/commit/047f82b12edf84674da465c406cd24fe94dc5d90))
* **sandbox:** make jellyfin provisioning --status read-only ([a911990](https://github.com/ravileal/anime-tracker/commit/a91199028a3f44e95c0a0319ed9284a7fa6f94bc))
* **scoring:** store the running rule's price and walk one pool ([b39f0a4](https://github.com/ravileal/anime-tracker/commit/b39f0a470712701366026b1b81d30aee89346953))
* **scoring:** walk the second level for every page criterion ([14b4784](https://github.com/ravileal/anime-tracker/commit/14b47849d751c2dd80a7d1cc06a9c7fb8c38050a))
* **series:** keep the next episode of an airing show with no episode count ([b05ce41](https://github.com/ravileal/anime-tracker/commit/b05ce41569ec2ff10009604c73cc4bb61fef2a8c))
* **smoke:** fail closed on library drift instead of printing a hollow PASS ([e4dc1ae](https://github.com/ravileal/anime-tracker/commit/e4dc1ae61e976975095292cbfc29dced96011df8))
* **tv:** give the player a ring it can keep ([93c7e91](https://github.com/ravileal/anime-tracker/commit/93c7e910110ee63244aef29e3da251ac20864447))
* **tv:** land every arrow on its spatial neighbour ([6fd1cef](https://github.com/ravileal/anime-tracker/commit/6fd1cef8444295e9e647814c3bddcb0ee2d9a022))
* **tv:** make the detail screens keep their rail, their query and their series ([9e124b0](https://github.com/ravileal/anime-tracker/commit/9e124b0d1564dc26d684d649d6583e2fe3035b11))
* **web:** accept every torrent-health verdict in the swap history ([a786f70](https://github.com/ravileal/anime-tracker/commit/a786f7035658fef5a4921dcee3dc5d23add669f0))
* **web:** align the card title block and keep the cover actions visible ([71e7304](https://github.com/ravileal/anime-tracker/commit/71e7304ca1c6152d67d695ed9fac10bb13dd1a57))
* **web:** an aired episode offers the download, not the release date ([0f21251](https://github.com/ravileal/anime-tracker/commit/0f2125177b57d0626543a15735276d6c908084c5))
* **web:** give release reads their own timeout ([e6e9f28](https://github.com/ravileal/anime-tracker/commit/e6e9f28334bf81a7a9a50790c08e6a6d5ee2644c))
* **web:** give the 340-click stepper clamp test its own timeout ([6a8161f](https://github.com/ravileal/anime-tracker/commit/6a8161f1da886a6be279450ba3e4eb5dfc11d37e))
* **web:** keep a swap whose chain ended without a candidate ([e34cd1b](https://github.com/ravileal/anime-tracker/commit/e34cd1b84df56dfceae6fb8e3324fca5dd615aef))
* **web:** never render a translation progress the api does not send ([a7b968f](https://github.com/ravileal/anime-tracker/commit/a7b968f4e3f5c5d1f3e325432095655364bd9281))
* **web:** never render an empty release chip ([1a143e3](https://github.com/ravileal/anime-tracker/commit/1a143e36c34941e19877ef515a90cb7e23ea6de9))
* **webos:** boot into a textless brand splash instead of status text ([fa909e2](https://github.com/ravileal/anime-tracker/commit/fa909e20cb58e8894b8c181082c856e2de2514df)), closes [#00c9a7](https://github.com/ravileal/anime-tracker/issues/00c9a7)
* **web:** paint the countdown and the info chip with tokens the theme declares ([b18eca0](https://github.com/ravileal/anime-tracker/commit/b18eca0a42105ea84117ec48d1c8caf00cc315a3))
* **web:** pin the download button to the row's right edge ([180dd7b](https://github.com/ravileal/anime-tracker/commit/180dd7b9361b4f13af1c0f5102de15db95c32749))
* **web:** show live download progress while the row is published ([fbcb189](https://github.com/ravileal/anime-tracker/commit/fbcb189bd619fdffa6b6fd1461b0e5289527550d))
