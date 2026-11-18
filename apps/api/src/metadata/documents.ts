/**
 * The two GraphQL documents the client ever sends. Kept as constants (not template-built at call
 * time) so a diff on the selection set is visible in review and the fixtures under
 * `fixtures/anilist/` can be checked against exactly these fields.
 *
 * `sort: [SEARCH_MATCH, POPULARITY_DESC]` is what makes AniList answer the right show *and* the
 * right one first: relevance decides the match (the default sort, `ID`, would return the oldest
 * entry that matches the words), and popularity breaks the tie between the equally relevant
 * entries — a search for "Yagate Kimi ni Naru" leads with the anime the user means instead of
 * whatever entry AniList happened to walk first. AniList applies the list in order.
 */

const MEDIA_FIELDS = `
    id
    idMal
    title { romaji english native }
    synonyms
    format
    seasonYear
    episodes
    status
    coverImage { large }
    bannerImage
    genres
    studios { edges { isMain node { name } } }
    averageScore
    description
    airingSchedule(perPage: 50) {
      nodes { episode airingAt }
    }
    relations {
      edges {
        relationType
        node {
          id
          idMal
          title { romaji english }
          format
          seasonYear
          status
          coverImage { large }
        }
      }
    }`;

export const SEARCH_QUERY = `query SearchAnime($search: String!, $perPage: Int!) {
  Page(page: 1, perPage: $perPage) {
    pageInfo { total currentPage lastPage hasNextPage }
    media(search: $search, type: ANIME, sort: [SEARCH_MATCH, POPULARITY_DESC]) {${MEDIA_FIELDS}
    }
  }
}`;

export const BY_ID_QUERY = `query AnimeById($id: Int!) {
  Media(id: $id, type: ANIME) {${MEDIA_FIELDS}
  }
}`;

/**
 * T42 — the seasonal discovery page. `sort: POPULARITY_DESC` is what makes the side column useful:
 * the season's most-watched shows first, not whatever AniList happened to walk first (the default
 * `ID` sort would list the oldest entry of the season). No `search:` here — the season *is* the
 * filter — and no `status:` either: "this season" already means the entries of that cour, and a
 * show that just finished still belongs to the season the viewer is browsing.
 *
 * T63 — `$page` is a variable: a cour holds more than one `perPage` (117 entries for FALL 2026 at
 * `perPage: 50`), so the route walks the pages instead of pretending the cour fits in one
 * (`Page(page: 1)` used to be hard-coded, which is how 87 titles became unreachable).
 *
 * Kept beside `SEARCH_QUERY`/`BY_ID_QUERY` (not built at call time) for the same reason: the
 * selection set is reviewable and the fixtures can be checked against exactly these fields.
 */
export const SEASON_QUERY = `query SeasonalAnime($season: MediaSeason!, $seasonYear: Int!, $perPage: Int!, $page: Int!) {
  Page(page: $page, perPage: $perPage) {
    pageInfo { total currentPage lastPage hasNextPage }
    media(season: $season, seasonYear: $seasonYear, type: ANIME, sort: [POPULARITY_DESC]) {${MEDIA_FIELDS}
    }
  }
}`;
