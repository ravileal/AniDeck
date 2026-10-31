/**
 * The two GraphQL documents the client ever sends. Kept as constants (not template-built at call
 * time) so a diff on the selection set is visible in review and the fixtures under
 * `fixtures/anilist/` can be checked against exactly these fields.
 *
 * `sort: SEARCH_MATCH` is what makes AniList rank "Yagate Kimi ni Naru" first; the default sort
 * (`ID`) would return the oldest match instead.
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
    media(search: $search, type: ANIME, sort: SEARCH_MATCH) {${MEDIA_FIELDS}
    }
  }
}`;

export const BY_ID_QUERY = `query AnimeById($id: Int!) {
  Media(id: $id, type: ANIME) {${MEDIA_FIELDS}
  }
}`;
