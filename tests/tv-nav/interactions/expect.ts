import type { Outcome } from './observe';

/**
 * What a press of OK *should* do, stated from the control's own identity, and the verdict.
 *
 * The arrow contract judges movement by geometry (`../graph.ts`). A press of OK has no geometry: it
 * has an identity. A card whose id names series 7 must open series 7 — not "a route", not "the
 * first card". So the rule here is a table from id to effect, written in the same words the screen
 * uses, and the verdict is "the effect of that control happened":
 *
 * | control | the effect it promises |
 * |---|---|
 * | `<section>:series:<N>` (shelf card) | `/tv/series/<N>` |
 * | `rail:season` / `rail:library` | `/tv/season` / the library anchor scrolled to the scroller's own `scroll-padding-top` |
 * | `tab:<t>` | the wall re-reads the cour `<t>` names, the tab paints as active, the subtitle names it |
 * | `past:<SEASON>:<YEAR>` | the wall re-reads that past cour and the chip paints as active |
 * | `season:<anilistId>` | `/tv/anilist/<anilistId>` |
 * | `add:<anilistId>` (in place) | `POST /api/v1/series` and the tile says «Na biblioteca» |
 * | `back` | `/tv` |
 * | `situation:<s>` | `PATCH /api/v1/series/<id>` (the paint follows the api's answer, see below) |
 * | `remove-series` | `DELETE /api/v1/series/<id>`, then `/tv` |
 * | `<season>:<n>` (episode row) | `/tv/play` when the row is playable, the watch request when it can be fetched (a failed row retries the download), nothing while it has not aired |
 * | `corner:delete:<row>` | the row arms its confirmation |
 * | `corner:download:<row>` | the episode's watch request (the «Baixar» corner) |
 * | `corner:info:<row>` | the failure dialog, with no write (the «Por que … falhou» corner) |
 * | `action:back` / `action:none` / `action:all` / `action:open` | `/tv` / the add then the new series / the same / the tracked series |
 *
 * Two rules are less absolute than the table suggests, and both are declared instead of hidden:
 *
 * - a selector pressed **while already active** re-selects what is already selected: no request is
 *   expected, and the tab is the only one whose paint is judged (`mark:`), because the situation
 *   chips paint from the api's answer and the recorded fixtures carry none for a PATCH — judging
 *   their paint would measure the stub, not the screen;
 * - an episode that has not aired is `none` on purpose: there is nothing to play and nothing to
 *   fetch. The graph records it as such so a later change is a diff, not a surprise.
 */

export type Fact = string;

export interface CardFacts {
  /** `data-playable="true"`: the row has a playable answer. */
  playable: boolean;
  /** `data-tv-soon="true"`: the episode has not aired yet. */
  soon: boolean;
  /** `data-episode-state`, for the report only. */
  state: string | null;
}

/** What the screen looked like immediately before the press. */
export interface Before {
  route: string;
  marks: string[];
  subtitle: string | null;
  card: CardFacts | null;
}

const SEASONS = ['WINTER', 'SPRING', 'SUMMER', 'FALL'] as const;

/**
 * The oracle's own copy of the four-cour calendar, so a request that names the wrong cour fails.
 * It mirrors `currentSeasonWindow`/`nextSeasonWindow` in `apps/web/src/api/series/seasons.ts`; a
 * test cannot import that module (it pulls the browser client), so the rule is restated here in
 * four lines — the same way `KEY_LABEL` restates the remote's key names.
 */
export function courFor(tab: 'current' | 'next' | 'past', now: Date): string {
  const index = Math.floor(now.getMonth() / 3);
  if (tab === 'current') return `${SEASONS[index] ?? 'WINTER'}:${String(now.getFullYear())}`;
  if (tab === 'next') {
    const next = (index + 1) % SEASONS.length;
    return `${SEASONS[next] ?? 'WINTER'}:${String(next === 0 ? now.getFullYear() + 1 : now.getFullYear())}`;
  }
  const previous = (index + 3) % SEASONS.length;
  return `${SEASONS[previous] ?? 'WINTER'}:${String(previous === 3 ? now.getFullYear() - 1 : now.getFullYear())}`;
}

/** The window the wall's subtitle names, as `<SEASON>:<YEAR>` — the paint's own reading. */
export function subtitleCour(label: string | null): string | null {
  if (label === null) return null;
  const match = /^(Inverno|Primavera|Verão|Outono)\s+de\s+(\d{4})/.exec(label.trim());
  if (match === null) return null;
  const season = { Inverno: 'WINTER', Primavera: 'SPRING', Verão: 'SUMMER', Outono: 'FALL' }[
    match[1] ?? ''
  ];
  return season === undefined ? null : `${season}:${match[2] ?? ''}`;
}

/** The season request the wall makes for one cour. */
export const seasonRequest = (cour: string): string => {
  const [season, year] = cour.split(':');
  return `GET /api/v1/metadata/season?limit=50&page=1&season=${String(season)}&year=${String(year)}`;
};

export interface Expectation {
  facts: Fact[];
  /** Why this is the expectation, in the viewer's words — stored in the graph. */
  sentence: string;
  /** A declared gap between the promise and what can be judged (the fixtures' own limits). */
  note?: string;
}

const SERIES_CARD = /^(?:[a-z-]+:)*series:(\d+)$/;
const SEASON_TILE = /^season:(\d+)$/;
const TAB = /^tab:(current|next|past)$/;
const PAST_CHIP = /^past:([A-Z]+):(\d{4})$/;
const EPISODE = /^(\d+):(\d+)$/;
const ADD = /^add:(\d+)$/;
const CORNER = /^corner:(delete|download|info):(\d+:\d+)$/;
const SITUATION = /^situation:(\w+)$/;
const ACTION = /^action:(\w+)$/;

/** The visible code of an episode row id (`4:6` → `S04E06`), as the card prints it. */
const codeOf = (id: string): string => {
  const [season = '0', number = '0'] = id.split(':');
  return `S${season.padStart(2, '0')}E${number.padStart(2, '0')}`;
};

/**
 * The effect `id` promises on `screen`, given the state just before the press.
 *
 * `seriesId` is the series a detail screen shows (the graph's own route names it), so the write
 * expectations point at the series the viewer is actually on.
 */
export function expectedFor(
  screen: string,
  id: string,
  before: Before,
  seriesId: number | null,
  now: Date,
): Expectation {
  const series = seriesId === null ? null : String(seriesId);

  const card = SERIES_CARD.exec(id);
  if (card !== null) {
    return {
      facts: [`route:/tv/series/${String(card[1])}`],
      sentence: `abre a série ${String(card[1])}`,
    };
  }

  const tile = SEASON_TILE.exec(id);
  if (tile !== null) {
    return {
      facts: [`route:/tv/anilist/${String(tile[1])}`],
      sentence: `abre a prévia do AniList ${String(tile[1])}`,
    };
  }

  const tab = TAB.exec(id);
  if (tab !== null) {
    const cour = courFor(tab[1] as 'current' | 'next' | 'past', now);
    const active = before.marks.includes(id);
    return active
      ? {
          facts: [`mark:${id}`],
          sentence: `a aba ${id} já estava ativa: a parede não é re-lida`,
          note: 'pressing the tab that is already selected re-selects it; the screen issues no request',
        }
      : {
          facts: [`request:${seasonRequest(cour)}`, `mark:${id}`, `subtitle:${cour}`],
          sentence: `a parede re-lê o cour ${cour} e a aba ${id} passa a ativa`,
        };
  }

  const past = PAST_CHIP.exec(id);
  if (past !== null) {
    const cour = `${String(past[1])}:${String(past[2])}`;
    return {
      facts: [`request:${seasonRequest(cour)}`, `mark:${id}`],
      sentence: `a parede re-lê o cour passado ${cour}`,
    };
  }

  const add = ADD.exec(id);
  if (add !== null) {
    return {
      facts: ['request:POST /api/v1/series', `owned:season:${String(add[1])}`],
      sentence: `pede para adicionar o AniList ${String(add[1])} à biblioteca`,
    };
  }

  const corner = CORNER.exec(id);
  if (corner !== null) {
    const row = String(corner[2]);
    if (corner[1] === 'delete') {
      return {
        facts: [`armed:${row}`],
        sentence: `arma a confirmação de exclusão do episódio ${row}`,
      };
    }
    if (corner[1] === 'info') {
      return {
        facts: [`dialog:${codeOf(row)}`],
        sentence: `explica por que o episódio ${row} falhou`,
      };
    }
    return {
      facts: [
        `request:POST /api/v1/series/${String(series)}/episodes/${row.replace(':', '/')}/watch`,
      ],
      sentence: `pede o download do episódio ${row}`,
    };
  }

  const episode = EPISODE.exec(id);
  if (episode !== null) {
    // T87: a failed row's OK retries the download — one watch request, never a dialog. The reason is
    // the info corner's own promise below, which keeps the `dialog:` + `no-request` judgement.
    if (before.card?.state === 'failed') {
      return {
        facts: [
          `request:POST /api/v1/series/${String(series)}/episodes/${id.replace(':', '/')}/watch`,
        ],
        sentence: `tenta de novo o download do episódio ${id}`,
      };
    }
    if (before.card?.soon === true) {
      return {
        facts: ['none'],
        sentence: `o episódio ${id} ainda não foi ao ar: não há o que tocar nem baixar`,
      };
    }
    if (before.card?.playable === true) {
      return { facts: ['route:/tv/play'], sentence: `abre o player no episódio ${id}` };
    }
    return {
      facts: [
        `request:POST /api/v1/series/${String(series)}/episodes/${id.replace(':', '/')}/watch`,
      ],
      sentence: `pede o episódio ${id} para assistir enquanto baixa`,
    };
  }

  if (id === 'back') {
    return { facts: ['route:/tv'], sentence: 'volta para a estante' };
  }

  if (id === 'remove-series') {
    return {
      facts: [`request:DELETE /api/v1/series/${String(series)}?deleteFiles=false`, 'route:/tv'],
      sentence: 'remove a série da biblioteca e volta para a estante',
    };
  }

  const situation = SITUATION.exec(id);
  if (situation !== null) {
    if (before.marks.includes(id)) {
      return {
        facts: [`mark:${id}`],
        sentence: `a situação ${situation[1] ?? ''} já estava ativa`,
      };
    }
    return {
      facts: [`request:PATCH /api/v1/series/${String(series)}`],
      sentence: `aplica a situação ${situation[1] ?? ''} na série`,
      note: 'the chip paints from the PATCH answer, and the recorded fixtures carry none; the mark is measured but not judged',
    };
  }

  if (id === 'rail:season') {
    return { facts: ['route:/tv/season'], sentence: 'abre a tela de lançamentos' };
  }

  if (id === 'rail:library') {
    /*
     * «Biblioteca» is a *section* of the shelf, and `pickSection` scrolls to its anchor — or, on a
     * shell screen that has no such section (`/tv/season`), comes back to the shelf. Both are the
     * item's own promise; which one applies is decided by the screen, not by this table.
     */
    return screen === 'tv'
      ? {
          facts: ['scroll:#tv-section-library'],
          sentence:
            'rola a estante até a âncora da biblioteca, no recuo que o próprio scroller declara',
        }
      : {
          facts: ['route:/tv'],
          sentence: 'a âncora da biblioteca não existe nesta tela: volta para a estante',
        };
  }

  const action = ACTION.exec(id);
  if (action !== null) {
    if (action[1] === 'back')
      return { facts: ['route:/tv'], sentence: 'sai da prévia para a estante' };
    if (action[1] === 'open') {
      return {
        facts: ['route~:/tv/series/'],
        sentence: 'abre a série que a prévia já rastreia',
      };
    }
    return {
      facts: ['request:POST /api/v1/series', 'route-id:/tv/series/'],
      sentence: `adiciona à biblioteca e abre a série que o POST criou (${action[1] ?? ''})`,
    };
  }

  throw new Error(`${screen}: no activation rule for the control "${id}"`);
}

/** What actually happened, in the same vocabulary as `Expectation.facts`. */
export function observedFacts(outcome: Outcome): Fact[] {
  const facts: Fact[] = [...outcome.requests.map((line) => `request:${line}`)];
  for (const mark of outcome.marks) facts.push(`mark:${mark}`);
  for (const owned of outcome.owned) facts.push(`owned:${owned}`);
  for (const armed of outcome.armed) facts.push(`armed:${armed}`);
  if (outcome.dialog !== null) facts.push(`dialog:${outcome.dialog}`);
  const cour = subtitleCour(outcome.subtitle);
  if (cour !== null) facts.push(`subtitle:${cour}`);
  return facts;
}

export interface Verdict {
  ok: boolean;
  /** The expectations that did not show up, in the same words the graph stores. */
  missing: Fact[];
  /** True when the press changed nothing observable at all. */
  inert: boolean;
}

/**
 * `true` when the effect happened.
 *
 * `route:`, `route~:` and `route-id:` are the facts that cannot be a subset: a navigation *replaces*
 * the document's address, so the destination is compared — exactly, by prefix, or by prefix plus a
 * numeric id (the routes whose id only exists once the write answered, where `/tv/series/undefined`
 * is a destination the viewer cannot use). Every other fact is an "and": the press must produce it,
 * and extra activity is not a failure — a card that opens a screen also makes the destination screen
 * fetch.
 */
export function judge(expectation: Expectation, outcome: Outcome, before: Before): Verdict {
  const observed = observedFacts(outcome);
  const inert =
    outcome.requests.length === 0 &&
    outcome.route === before.route &&
    outcome.armed.length === 0 &&
    (outcome.owned.join(',') === '' || before.marks.length > 0);

  if (expectation.facts.includes('none')) {
    return {
      ok: outcome.requests.length === 0 && outcome.route === before.route,
      missing: [],
      inert,
    };
  }

  const missing: Fact[] = [];
  for (const fact of expectation.facts) {
    if (fact.startsWith('route~:')) {
      const prefix = fact.slice('route~:'.length);
      if (!outcome.route.startsWith(prefix)) missing.push(fact);
      continue;
    }
    if (fact.startsWith('route:')) {
      if (outcome.route !== fact.slice('route:'.length)) missing.push(fact);
      continue;
    }
    if (fact.startsWith('route-id:')) {
      const prefix = fact.slice('route-id:'.length);
      const rest = outcome.route.startsWith(prefix) ? outcome.route.slice(prefix.length) : null;
      if (rest === null || !/^\d+$/.test(rest)) missing.push(fact);
      continue;
    }
    if (fact.startsWith('scroll:')) {
      const selector = fact.slice('scroll:'.length);
      if (outcome.scroll?.selector !== selector || outcome.scroll.atPadding !== true) {
        missing.push(fact);
      }
      continue;
    }
    if (fact.startsWith('dialog:')) {
      if (outcome.dialog !== fact.slice('dialog:'.length) || outcome.route !== before.route) {
        missing.push(fact);
      }
      continue;
    }
    if (!observed.includes(fact)) missing.push(fact);
  }
  // A dialog promise also says the press wrote nothing: the card explains, it does not watch.
  if (expectation.facts.some((fact) => fact.startsWith('dialog:')) && outcome.requests.length > 0) {
    missing.push('no-request');
  }
  return { ok: missing.length === 0, missing, inert };
}
