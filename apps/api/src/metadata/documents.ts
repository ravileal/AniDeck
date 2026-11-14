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
