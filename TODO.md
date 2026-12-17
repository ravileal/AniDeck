# TODO: TV como front padrão; desktop removido

## Passos

- [ ] 1. Reescrever `apps/web/src/routes.tsx` com nova tabela de rotas
- [ ] 2. Atualizar `apps/web/src/App.tsx` - tvMode=true constante, remover AppSidebar
- [ ] 3. Apagar arquivos desktop listados no spec
- [ ] 4. Atualizar `webos/index.html` route: '/'
- [ ] 5. Rodar testes (`nx test web`) e verificar resultados

## Arquivos a apagar (do spec)

### Pages desktop
- [ ] `apps/web/src/pages/LibraryPage.tsx`
- [ ] `apps/web/src/pages/SeriesPage.tsx`
- [ ] `apps/web/src/pages/ScoringPage.tsx`
- [ ] `apps/web/src/pages/ScoringGlobalPage.tsx`
- [ ] `apps/web/src/pages/AnimePreviewPage.tsx`
- [ ] `apps/web/src/pages/SeasonPage.tsx`
- [ ] `apps/web/src/pages/QueuePage.tsx`

### Components desktop
- [ ] `apps/web/src/components/AppSidebar.tsx`
- [ ] `apps/web/src/pages/components/ContinueWatching.tsx`
- [ ] `apps/web/src/pages/components/SeriesCard.tsx`
- [ ] `apps/web/src/pages/components/AnimeSearchPanel.tsx`
- [ ] `apps/web/src/pages/components/AppSidebar.tsx` (duplicate path)
- [ ] `apps/web/src/pages/components/SeriesModeModal.tsx`
- [ ] `apps/web/src/pages/components/TorrentHistoryModal.tsx`
- [ ] `apps/web/src/pages/components/EpisodeOptionsModal.tsx`
- [ ] `apps/web/src/pages/components/EpisodeFailureModal.tsx`
- [ ] `apps/web/src/pages/components/PlayerModal.tsx`
- [ ] `apps/web/src/pages/components/QueueRow.tsx`
- [ ] `apps/web/src/pages/components/QueueRowHistory.tsx`
- [ ] `apps/web/src/pages/components/QueueRowDismiss.tsx`
- [ ] `apps/web/src/pages/components/EpisodeRow.tsx`
- [ ] `apps/web/src/pages/components/EpisodeDownloadModal.tsx`
- [ ] `apps/web/src/pages/components/PlaybackButton.tsx`
- [ ] `apps/web/src/pages/components/PlayControl.tsx`
- [ ] `apps/web/src/pages/components/CollapsibleSection.tsx`
- [ ] `apps/web/src/pages/components/RowIconActions.tsx`
- [ ] `apps/web/src/pages/components/icons.tsx`
- [ ] `apps/web/src/pages/components/playGlyph.tsx`

### Pages subdirectories
- [ ] `apps/web/src/pages/scoring/` (entire directory)
- [ ] `apps/web/src/pages/queue-screen/` (entire directory, exceto o que TV reusa)
- [ ] `apps/web/src/pages/components/anime-preview/` (se existir)
- [ ] `apps/web/src/pages/components/library/` (se existir)
- [ ] `apps/web/src/pages/components/series-screen/` (se existir)
- [ ] `apps/web/src/pages/series-screen/` (exceto o que TV reusa)
- [ ] `apps/web/src/pages/scoring-global/` (se existir)

### API
- [ ] `apps/web/src/api/scoring.ts` + barrel `apps/web/src/api/scoring/`

### Testes desktop (apagar ou adaptar)
- [ ] Todos os `.test.tsx` das páginas/components apagados

## Verificação final
- [ ] `git diff --stat` mostrando deleções + rotas novas
- [ ] `nx test web` passa
- [ ] `grep -r "detectTvMode" apps/web/src/tv/tvMode.ts` → função mantida
- [ ] `cat webos/index.html | grep route` → `route: '/'`