import { createHash } from 'node:crypto';

const HASH_RE = /^[0-9a-f]{40}$/;
const FAULT_KINDS = new Set(['http-500', 'result-error', 'invalid-json', 'disconnect', 'delay']);
const BASE_TIME = 1_700_000_000;
const DEFAULT_SESSION_FIELDS = Object.freeze({
  'download-dir': '/downloads',
  'rpc-version': 17,
  'rpc-version-minimum': 14,
  version: '4.0.0-fake',
});

const fail = (message) => {
  throw new Error(message);
};

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const assertHash = (value, label) => {
  if (typeof value !== 'string' || !HASH_RE.test(value)) {
    fail(`${label}: expected 40 lowercase hex characters, got ${JSON.stringify(value)}`);
  }
  return value;
};

const assertNonNegativeInt = (value, label) => {
  if (!Number.isInteger(value) || value < 0) {
    fail(`${label}: expected a non-negative integer, got ${JSON.stringify(value)}`);
  }
  return value;
};

const assertNonNegativeNumber = (value, label) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail(`${label}: expected a non-negative number, got ${JSON.stringify(value)}`);
  }
  return value;
};

const assertRange = (value, min, max, label) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(`${label}: expected a number between ${min} and ${max}, got ${JSON.stringify(value)}`);
  }
  return value;
};

const deepFreeze = (value) => {
  if (value === null || typeof value !== 'object') return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
};

export function seededInfoHash(seed) {
  if (typeof seed !== 'string' || seed.length === 0) {
    fail('seededInfoHash: seed must be a non-empty string');
  }
  return createHash('sha1').update(seed).digest('hex');
}

export function makeFile(name, { length = 100_000_000, bytesCompleted = 0, wanted = true } = {}) {
  return { name, length, bytesCompleted, wanted };
}

export function makeTorrent({
  infoHash,
  name,
  downloadDir = '/downloads',
  files = [],
  status = 4,
  percentDone,
  peersConnected = 10,
  rateDownload = 0,
  rateUpload = 0,
  addedDate = BASE_TIME,
  activityDate = addedDate,
  error = 0,
  errorString = '',
  labels = [],
  metadata = {},
  timeline = [],
  reportedHash,
  add = {},
  remove = {},
  present = true,
} = {}) {
  return {
    infoHash,
    name: name ?? infoHash,
    downloadDir,
    files,
    status,
    ...(percentDone === undefined ? {} : { percentDone }),
    peersConnected,
    rateDownload,
    rateUpload,
    addedDate,
    activityDate,
    error,
    errorString,
    labels,
    metadata: { afterGets: 0, afterMs: 0, never: false, ...metadata },
    timeline,
    ...(reportedHash === undefined ? {} : { reportedHash }),
    add: { duplicate: false, error: null, remap: null, ...add },
    remove: { refused: false, error: 'remove refused', ...remove },
    present,
  };
}

const pad = (value, width) => String(value).padStart(width, '0');

export function episodeFileName({
  series = 'Show',
  season = 1,
  episode = 1,
  style = 'SxxExx',
  variant = '',
  ext = 'mkv',
  folder,
} = {}) {
  let code;
  if (style === 'SxxExx') code = `S${pad(season, 2)}E${pad(episode, 2)}`;
  else if (style === 'number') code = pad(episode, 2);
  else if (style === 'absolute') code = pad(episode, 3);
  else if (style === 'dot-number') code = pad(episode, 3);
  else fail(`episodeFileName: unknown style ${JSON.stringify(style)}`);
  const extension = String(ext).replace(/^\./, '');
  const stem =
    style === 'dot-number'
      ? `${series}.${code}${variant ?? ''}`
      : `${series} - ${code}${variant ?? ''}`;
  const file = `${stem}.${extension}`;
  if (folder === undefined || folder === null || folder === '') return file;
  return `${String(folder).replace(/\/+$/, '')}/${file}`;
}

const normaliseFiles = (input, label) => {
  if (!Array.isArray(input.files)) fail(`${label}.files: expected an array`);
  const files = [];
  const fileStats = [];
  input.files.forEach((raw, index) => {
    if (!isPlainObject(raw)) fail(`${label}.files[${index}]: expected an object`);
    if (typeof raw.name !== 'string' || raw.name.length === 0) {
      fail(`${label}.files[${index}].name: expected a non-empty string`);
    }
    if (!Number.isInteger(raw.length) || raw.length < 0) {
      fail(`${label}.files[${index}].length: expected a non-negative integer`);
    }
    const bytesCompleted = assertNonNegativeInt(
      raw.bytesCompleted ?? 0,
      `${label}.files[${index}].bytesCompleted`,
    );
    const statInput = Array.isArray(input.fileStats) ? input.fileStats[index] : undefined;
    const wanted = raw.wanted ?? statInput?.wanted ?? true;
    if (typeof wanted !== 'boolean') fail(`${label}.files[${index}].wanted: expected a boolean`);
    const priority = statInput?.priority ?? 0;
    if (!Number.isInteger(priority))
      fail(`${label}.fileStats[${index}].priority: expected an integer`);
    const clamped = Math.min(bytesCompleted, raw.length);
    files.push({ name: raw.name, length: raw.length, bytesCompleted: clamped });
    fileStats.push({ wanted, priority, bytesCompleted: clamped });
  });
  return { files, fileStats };
};

const deriveMetrics = (torrent) => {
  let totalSize = 0;
  let sizeWhenDone = 0;
  let leftUntilDone = 0;
  torrent.files.forEach((file, index) => {
    totalSize += file.length;
    if (torrent.fileStats[index].wanted) {
      sizeWhenDone += file.length;
      leftUntilDone += file.length - file.bytesCompleted;
    }
  });
  const percentDone =
    sizeWhenDone === 0
      ? torrent.files.length === 0
        ? 0
        : 1
      : (sizeWhenDone - leftUntilDone) / sizeWhenDone;
  return { totalSize, sizeWhenDone, leftUntilDone, percentDone };
};

const normaliseTimeline = (timeline, label) => {
  if (!Array.isArray(timeline)) fail(`${label}.timeline: expected an array`);
  let previous = -1;
  return timeline.map((event, index) => {
    if (!isPlainObject(event)) fail(`${label}.timeline[${index}]: expected an object`);
    const atMs = assertNonNegativeInt(event.atMs, `${label}.timeline[${index}].atMs`);
    if (atMs < previous) fail(`${label}.timeline: events must be in ascending atMs order`);
    previous = atMs;
    if (!isPlainObject(event.patch)) fail(`${label}.timeline[${index}].patch: expected an object`);
    const patch = { ...event.patch };
    if (
      patch.status !== undefined &&
      (!Number.isInteger(patch.status) || patch.status < 0 || patch.status > 6)
    ) {
      fail(`${label}.timeline[${index}].patch.status: expected an integer between 0 and 6`);
    }
    if (patch.percentDone !== undefined) {
      assertRange(patch.percentDone, 0, 1, `${label}.timeline[${index}].patch.percentDone`);
    }
    for (const key of ['rateDownload', 'rateUpload', 'addedDate', 'activityDate']) {
      if (patch[key] !== undefined)
        assertNonNegativeNumber(patch[key], `${label}.timeline[${index}].patch.${key}`);
    }
    if (patch.peersConnected !== undefined) {
      assertNonNegativeInt(
        patch.peersConnected,
        `${label}.timeline[${index}].patch.peersConnected`,
      );
    }
    if (patch.files !== undefined) {
      if (!Array.isArray(patch.files))
        fail(`${label}.timeline[${index}].patch.files: expected an array`);
      patch.files = patch.files.map((update, updateIndex) => {
        if (!isPlainObject(update))
          fail(`${label}.timeline[${index}].patch.files[${updateIndex}]: expected an object`);
        const copy = { ...update };
        assertNonNegativeInt(
          copy.index,
          `${label}.timeline[${index}].patch.files[${updateIndex}].index`,
        );
        if (copy.bytesCompleted !== undefined) {
          assertNonNegativeInt(
            copy.bytesCompleted,
            `${label}.timeline[${index}].patch.files[${updateIndex}].bytesCompleted`,
          );
        }
        if (copy.length !== undefined) {
          assertNonNegativeInt(
            copy.length,
            `${label}.timeline[${index}].patch.files[${updateIndex}].length`,
          );
        }
        if (copy.wanted !== undefined && typeof copy.wanted !== 'boolean') {
          fail(
            `${label}.timeline[${index}].patch.files[${updateIndex}].wanted: expected a boolean`,
          );
        }
        return copy;
      });
    }
    return { atMs, patch };
  });
};

const normaliseMetadata = (metadata, label) => {
  if (!isPlainObject(metadata)) fail(`${label}.metadata: expected an object`);
  const afterGets = assertNonNegativeInt(metadata.afterGets ?? 0, `${label}.metadata.afterGets`);
  const afterMs = assertNonNegativeInt(metadata.afterMs ?? 0, `${label}.metadata.afterMs`);
  if (metadata.never !== undefined && typeof metadata.never !== 'boolean') {
    fail(`${label}.metadata.never: expected a boolean`);
  }
  return { afterGets, afterMs, never: metadata.never === true };
};

const normaliseAdd = (add, label) => {
  if (!isPlainObject(add)) fail(`${label}.add: expected an object`);
  if (add.duplicate !== undefined && typeof add.duplicate !== 'boolean') {
    fail(`${label}.add.duplicate: expected a boolean`);
  }
  if (add.error !== undefined && add.error !== null && typeof add.error !== 'string') {
    fail(`${label}.add.error: expected a string or null`);
  }
  const remap = add.remap ?? null;
  if (remap !== null) assertHash(remap, `${label}.add.remap`);
  return { duplicate: add.duplicate === true, error: add.error ?? null, remap };
};

const normaliseRemove = (remove, label) => {
  if (!isPlainObject(remove)) fail(`${label}.remove: expected an object`);
  if (remove.refused !== undefined && typeof remove.refused !== 'boolean') {
    fail(`${label}.remove.refused: expected a boolean`);
  }
  if (remove.error !== undefined && typeof remove.error !== 'string') {
    fail(`${label}.remove.error: expected a string`);
  }
  return { refused: remove.refused === true, error: remove.error ?? 'remove refused' };
};

const normaliseTorrent = (input, index, { requireInfoHash = true } = {}) => {
  const label = `torrents[${index}]`;
  if (!isPlainObject(input)) fail(`${label}: expected an object`);
  const infoHash = requireInfoHash
    ? assertHash(input.infoHash, `${label}.infoHash`)
    : assertHash(input.infoHash ?? seededInfoHash('__template__'), `${label}.infoHash`);
  const name = input.name ?? infoHash;
  if (typeof name !== 'string' || name.length === 0)
    fail(`${label}.name: expected a non-empty string`);
  if (
    input.downloadDir !== undefined &&
    (typeof input.downloadDir !== 'string' || input.downloadDir === '')
  ) {
    fail(`${label}.downloadDir: expected a non-empty string`);
  }
  const status = input.status ?? 4;
  if (!Number.isInteger(status) || status < 0 || status > 6) {
    fail(`${label}.status: expected an integer between 0 and 6`);
  }
  if (input.percentDone !== undefined) assertRange(input.percentDone, 0, 1, `${label}.percentDone`);
  const peersConnected = assertNonNegativeInt(
    input.peersConnected ?? 10,
    `${label}.peersConnected`,
  );
  const rateDownload = assertNonNegativeNumber(input.rateDownload ?? 0, `${label}.rateDownload`);
  const rateUpload = assertNonNegativeNumber(input.rateUpload ?? 0, `${label}.rateUpload`);
  const addedDate = assertNonNegativeNumber(input.addedDate ?? BASE_TIME, `${label}.addedDate`);
  const activityDate = assertNonNegativeNumber(
    input.activityDate ?? addedDate,
    `${label}.activityDate`,
  );
  const error = input.error ?? 0;
  if (!Number.isInteger(error) || error < 0)
    fail(`${label}.error: expected a non-negative integer`);
  const errorString = input.errorString ?? '';
  if (typeof errorString !== 'string') fail(`${label}.errorString: expected a string`);
  const labels = input.labels ?? [];
  if (!Array.isArray(labels) || labels.some((labelValue) => typeof labelValue !== 'string')) {
    fail(`${label}.labels: expected an array of strings`);
  }
  const metadata = normaliseMetadata(input.metadata ?? {}, label);
  const timeline = normaliseTimeline(input.timeline ?? [], label);
  const reportedHash =
    input.reportedHash === undefined || input.reportedHash === null
      ? null
      : assertHash(input.reportedHash, `${label}.reportedHash`);
  const add = normaliseAdd(input.add ?? {}, label);
  const remove = normaliseRemove(input.remove ?? {}, label);
  if (input.present !== undefined && typeof input.present !== 'boolean') {
    fail(`${label}.present: expected a boolean`);
  }
  const { files, fileStats } = normaliseFiles(input, label);
  if (input.percentDone !== undefined) {
    files.forEach((file, fileIndex) => {
      if (fileStats[fileIndex].wanted) {
        const completed = Math.min(file.length, Math.round(file.length * input.percentDone));
        file.bytesCompleted = completed;
        fileStats[fileIndex].bytesCompleted = completed;
      }
    });
  }
  const torrent = {
    infoHash,
    name,
    downloadDir: input.downloadDir ?? '/downloads',
    status,
    peersConnected,
    rateDownload,
    rateUpload,
    addedDate,
    activityDate,
    error,
    errorString,
    labels: [...labels],
    metadata,
    timeline,
    reportedHash,
    add,
    remove,
    present: input.present !== false,
    files,
    fileStats,
  };
  Object.assign(torrent, deriveMetrics(torrent));
  return torrent;
};

const normaliseFault = (fault, index) => {
  const label = `faults[${index}]`;
  if (!isPlainObject(fault)) fail(`${label}: expected an object`);
  if (typeof fault.kind !== 'string' || !FAULT_KINDS.has(fault.kind)) {
    fail(`${label}.kind: unknown fault kind ${JSON.stringify(fault.kind)}`);
  }
  const method = fault.method ?? '*';
  if (typeof method !== 'string' || method.length === 0)
    fail(`${label}.method: expected a non-empty string`);
  const onCall = fault.onCall ?? null;
  if (onCall !== null && (!Number.isInteger(onCall) || onCall < 1)) {
    fail(`${label}.onCall: expected a positive integer or null`);
  }
  const delayMs = assertNonNegativeNumber(fault.delayMs ?? 0, `${label}.delayMs`);
  const result = fault.result ?? 'error';
  if (typeof result !== 'string') fail(`${label}.result: expected a string`);
  const status = fault.status ?? 500;
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    fail(`${label}.status: expected an HTTP status integer`);
  }
  return { kind: fault.kind, method, onCall, delayMs, result, status };
};

const normaliseAuth = (auth) => {
  if (auth === undefined || auth === null) return null;
  if (!isPlainObject(auth)) fail('auth: expected an object or null');
  if (typeof auth.username !== 'string' || typeof auth.password !== 'string') {
    fail('auth: username and password must be strings');
  }
  return { username: auth.username, password: auth.password };
};

const normaliseSession = (session) => {
  if (session !== undefined && !isPlainObject(session)) fail('session: expected an object');
  const source = session ?? {};
  const rotateEvery = source.rotateEvery ?? null;
  if (rotateEvery !== null && (!Number.isInteger(rotateEvery) || rotateEvery < 1)) {
    fail('session.rotateEvery: expected a positive integer or null');
  }
  if (source.fields !== undefined && !isPlainObject(source.fields)) {
    fail('session.fields: expected an object');
  }
  return { rotateEvery, fields: { ...DEFAULT_SESSION_FIELDS, ...(source.fields ?? {}) } };
};

const normaliseAliases = (aliases) => {
  if (aliases === undefined) return {};
  if (!isPlainObject(aliases)) fail('aliases: expected an object');
  const out = {};
  for (const [key, value] of Object.entries(aliases)) {
    assertHash(value, `aliases[${JSON.stringify(key)}]`);
    out[key] = value;
  }
  return out;
};

const normaliseAddTemplate = (template) => {
  if (template === undefined || template === null) return null;
  const normalised = normaliseTorrent(template, 0, { requireInfoHash: false });
  const { infoHash: _ignored, present: _present, ...rest } = normalised;
  return rest;
};

export function normaliseScenario(input) {
  if (!isPlainObject(input)) fail('scenario: expected an object');
  const name = input.name ?? 'custom';
  if (typeof name !== 'string' || name.length === 0)
    fail('scenario.name: expected a non-empty string');
  if (input.torrents !== undefined && !Array.isArray(input.torrents)) {
    fail('scenario.torrents: expected an array');
  }
  const torrents = (input.torrents ?? []).map((torrent, index) => normaliseTorrent(torrent, index));
  const faults = input.faults ?? [];
  if (!Array.isArray(faults)) fail('scenario.faults: expected an array');
  const freeSpace = assertNonNegativeNumber(
    input.freeSpace ?? 1_000_000_000_000,
    'scenario.freeSpace',
  );
  const scenario = {
    name,
    torrents,
    aliases: normaliseAliases(input.aliases),
    auth: normaliseAuth(input.auth),
    session: normaliseSession(input.session),
    faults: faults.map((fault, index) => normaliseFault(fault, index)),
    freeSpace,
    addTemplate: normaliseAddTemplate(input.addTemplate),
  };
  return deepFreeze(scenario);
}

const episodeFiles = (series, season, episodes, lengthBase = 350_000_000) =>
  episodes.map((episode) =>
    makeFile(episodeFileName({ series, season, episode }), {
      length: lengthBase + episode,
    }),
  );

const range = (start, end) => Array.from({ length: end - start + 1 }, (_, index) => start + index);

const RAW_PRESETS = {
  'single-episode': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('single-episode'),
        name: '[Group] Show - S01E01 [1080p]',
        files: [makeFile('Show - S01E01.mkv', { length: 350_000_000 })],
        status: 4,
        peersConnected: 12,
      }),
    ],
  },
  'season-pack-12': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('season-pack-12'),
        name: '[Group] Show S01 [1080p]',
        files: [
          ...episodeFiles('Show', 1, range(1, 12)).map((file) => ({
            ...file,
            name: `Show/${file.name}`,
          })),
          makeFile('Show/Show.nfo', { length: 2048 }),
          makeFile('Show/Season 01.nfo', { length: 1024 }),
        ],
        status: 4,
        peersConnected: 12,
      }),
    ],
  },
  'pack-missing-e08-duplicate-e18': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('pack-missing-e08-duplicate-e18'),
        name: '[King Cold] Dragon Ball Z 1-291 [BD 1080p]',
        files: range(1, 291).flatMap((episode) => {
          if (episode === 8) return [];
          const folder = '[King Cold] Dragon Ball Z 1-291 [BD 1080p]';
          const files = [
            makeFile(episodeFileName({ series: 'Dragon Ball Z', season: 1, episode, folder }), {
              length: 150_000_000 + episode * 1000,
            }),
          ];
          if (episode === 18) {
            files.push(
              makeFile(
                episodeFileName({
                  series: 'Dragon Ball Z',
                  season: 1,
                  episode,
                  variant: 'v2',
                  folder,
                }),
                { length: 151_000_000 },
              ),
            );
          }
          return files;
        }),
        status: 4,
        peersConnected: 11,
      }),
    ],
  },
  'duplicate-same-episode': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('duplicate-same-episode'),
        name: '[Group] Show - S01E03 [BD 1080p]',
        files: [
          makeFile('Show - S01E03.mkv', { length: 300_000_000 }),
          makeFile('Show - S01E03 [BD].mkv', { length: 320_000_000 }),
        ],
        status: 4,
        peersConnected: 8,
      }),
    ],
  },
  'versioned-duplicates': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('versioned-duplicates'),
        name: '[Group] Show - S01E01 v2',
        files: [
          makeFile('Show - S01E01.mkv', { length: 300_000_000 }),
          makeFile('Show - S01E01v2.mkv', { length: 310_000_000 }),
        ],
        status: 4,
        peersConnected: 9,
      }),
    ],
  },
  'batch-unnamed-absolute': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('batch-unnamed-absolute'),
        name: '[Group] Show Batch 008-009',
        files: [
          makeFile('Show - 008.mkv', { length: 300_000_000 }),
          makeFile('Show - 009.mkv', { length: 301_000_000 }),
        ],
        status: 4,
        peersConnected: 7,
      }),
    ],
  },
  'multi-season-pack': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('multi-season-pack'),
        name: '[Group] Show S01-S02 [1080p]',
        files: [
          ...episodeFiles('Show', 1, range(1, 12)).map((file) => ({
            ...file,
            name: `Show/Season 01/${file.name}`,
          })),
          ...episodeFiles('Show', 2, range(1, 12)).map((file) => ({
            ...file,
            name: `Show/Season 02/${file.name}`,
          })),
        ],
        status: 4,
        peersConnected: 14,
      }),
    ],
  },
  'nested-paths-extras': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('nested-paths-extras'),
        name: '[Group] Show [日本語] 字幕',
        files: [
          makeFile('Show [日本語] 字幕/Season 01/Show - S01E01.mkv', { length: 350_000_000 }),
          makeFile('Show [日本語] 字幕/Season 01/Show - S01E01.ass', { length: 50_000 }),
          makeFile('Show [日本語] 字幕/Extras/Fonts/Some Font.ttf', { length: 120_000 }),
          makeFile('Show [日本語] 字幕/Extras/Show - S01E01.sample.mkv', { length: 5_000_000 }),
          makeFile('Show [日本語] 字幕/Extras/Show - OP.mkv', { length: 90_000_000 }),
          makeFile('Show [日本語] 字幕/Extras/Show - ED.mkv', { length: 90_000_000 }),
          makeFile('Show [日本語] 字幕/Show.nfo', { length: 2048 }),
        ],
        status: 4,
        peersConnected: 6,
      }),
    ],
  },
  'zero-byte-and-oversized': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('zero-byte-and-oversized'),
        name: '[Group] Show Edge Sizes',
        files: [
          makeFile('Show - S01E01.mkv', { length: 0 }),
          makeFile('Show - S01E02.mkv', { length: 1_200_000_000_000 }),
          makeFile('Show - S01E03.mkv', { length: 350_000_000 }),
        ],
        status: 4,
        peersConnected: 5,
      }),
    ],
  },
  'metadata-delayed': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('metadata-delayed'),
        name: '[Group] Delayed Show - S01E01 [1080p]',
        files: [makeFile('Delayed Show - S01E01.mkv', { length: 350_000_000 })],
        status: 4,
        metadata: { afterGets: 3, never: false },
        present: false,
      }),
    ],
  },
  'metadata-timeout': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('metadata-timeout'),
        name: '[Group] Missing Metadata Show - S01E01 [1080p]',
        files: [makeFile('Missing Metadata Show - S01E01.mkv', { length: 350_000_000 })],
        status: 4,
        metadata: { never: true },
        present: false,
      }),
    ],
  },
  'add-duplicate': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('add-duplicate'),
        name: '[Group] Duplicate Show - S01E01',
        files: [makeFile('Duplicate Show - S01E01.mkv', { length: 350_000_000 })],
        status: 4,
        add: { duplicate: true },
      }),
    ],
  },
  'add-error': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('add-error'),
        name: '[Group] Broken Show - S01E01',
        files: [makeFile('Broken Show - S01E01.mkv', { length: 350_000_000 })],
        status: 4,
        add: { error: 'invalid or corrupt torrent file' },
        present: false,
      }),
    ],
  },
  'hash-mismatch': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('hash-mismatch'),
        reportedHash: seededInfoHash('hash-mismatch-reported'),
        name: '[Group] Mismatch Show - S01E01',
        files: [makeFile('Mismatch Show - S01E01.mkv', { length: 350_000_000 })],
        status: 4,
      }),
    ],
  },
  'shared-hash-two-episodes': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('shared-hash-two-episodes'),
        name: '[Group] Shared Show S02 Pack',
        files: [
          makeFile(episodeFileName({ series: 'Shared Show', season: 2, episode: 5 }), {
            length: 350_000_000,
          }),
          makeFile(episodeFileName({ series: 'Shared Show', season: 2, episode: 8 }), {
            length: 350_000_000,
          }),
        ],
        status: 4,
        labels: ['shared-pack'],
      }),
    ],
  },
  'shared-hash-two-seasons': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('shared-hash-two-seasons'),
        name: '[Group] Shared Show S01-S02 Pack',
        files: [
          makeFile(episodeFileName({ series: 'Shared Show', season: 1, episode: 5 }), {
            length: 350_000_000,
          }),
          makeFile(episodeFileName({ series: 'Shared Show', season: 2, episode: 1 }), {
            length: 350_000_000,
          }),
        ],
        status: 4,
        labels: ['shared-seasons'],
      }),
    ],
  },
  'already-complete-partial': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('already-complete'),
        name: '[Group] Complete Show - S01E01',
        files: [
          makeFile('Complete Show - S01E01.mkv', {
            length: 400_000_000,
            bytesCompleted: 400_000_000,
          }),
        ],
        status: 6,
      }),
      makeTorrent({
        infoHash: seededInfoHash('already-partial'),
        name: '[Group] Partial Show - S01E01',
        files: [
          makeFile('Partial Show - S01E01.mkv', {
            length: 100_000_000,
            bytesCompleted: 37_000_000,
          }),
          makeFile('Partial Show - S01E02.mkv', {
            length: 100_000_000,
            bytesCompleted: 37_000_000,
          }),
        ],
        status: 4,
      }),
    ],
  },
  'stalled-zero-peers': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('stalled-zero-peers'),
        name: '[Group] Stalled Show - S01E01',
        files: [
          makeFile('Stalled Show - S01E01.mkv', {
            length: 350_000_000,
            bytesCompleted: 35_000_000,
          }),
        ],
        status: 4,
        peersConnected: 0,
        rateDownload: 0,
        addedDate: BASE_TIME - 30 * 86_400,
        activityDate: BASE_TIME - 30 * 86_400,
      }),
    ],
  },
  'remove-refused': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('remove-refused'),
        name: '[Group] Refused Show - S01E01',
        files: [makeFile('Refused Show - S01E01.mkv', { length: 350_000_000 })],
        status: 4,
        remove: { refused: true, error: 'remove refused by fake' },
      }),
    ],
  },
  'auth-and-session-rotation': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('auth-and-session-rotation'),
        name: '[Group] Auth Show - S01E01',
        files: [makeFile('Auth Show - S01E01.mkv', { length: 350_000_000 })],
        status: 4,
      }),
    ],
    auth: { username: 'anideck', password: 'fake-transmission-password' },
    session: { rotateEvery: 2 },
  },
  'two-series-isolation': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('two-series-isolation-a'),
        name: '[Group] Alpha Show - S01E01',
        downloadDir: '/downloads/alpha',
        files: [
          makeFile('Alpha Show - S01E01.mkv', {
            length: 300_000_000,
            bytesCompleted: 300_000_000,
          }),
          makeFile('Alpha Show - S01E02.mkv', {
            length: 300_000_000,
            bytesCompleted: 300_000_000,
          }),
        ],
        status: 6,
        labels: ['series-alpha'],
      }),
      makeTorrent({
        infoHash: seededInfoHash('two-series-isolation-b'),
        name: '[Group] Beta Show - S01E01',
        downloadDir: '/downloads/beta',
        files: [
          makeFile('Beta Show - S01E01.mkv', {
            length: 280_000_000,
            bytesCompleted: 280_000_000,
          }),
        ],
        status: 6,
        labels: ['series-beta'],
      }),
    ],
  },
  'same-hash-two-indexers': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('same-hash-two-indexers'),
        name: '[Nyaa] Same Show - S01E01 [1080p]',
        files: [makeFile('Same Show - S01E01.mkv', { length: 350_000_000 })],
        status: 4,
        labels: ['nyaa-release'],
      }),
    ],
    aliases: {
      'https://nyaa.test/download/1': seededInfoHash('same-hash-two-indexers'),
      'https://tokyotosho.test/download/1': seededInfoHash('same-hash-two-indexers'),
    },
  },
  'healthy-and-stalled': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('healthy-and-stalled-stalled'),
        name: '[Group] Stalled Candidate - S01E01',
        files: [
          makeFile('Stalled Candidate - S01E01.mkv', {
            length: 350_000_000,
            bytesCompleted: 35_000_000,
          }),
        ],
        status: 4,
        peersConnected: 0,
        rateDownload: 0,
        addedDate: BASE_TIME - 30 * 86_400,
        activityDate: BASE_TIME - 30 * 86_400,
      }),
      makeTorrent({
        infoHash: seededInfoHash('healthy-and-stalled-healthy'),
        name: '[Group] Healthy Candidate - S01E01',
        files: [
          makeFile('Healthy Candidate - S01E01.mkv', {
            length: 350_000_000,
            bytesCompleted: 140_000_000,
          }),
        ],
        status: 4,
        peersConnected: 12,
        rateDownload: 500_000,
        rateUpload: 10_000,
        addedDate: BASE_TIME - 60,
        activityDate: BASE_TIME,
      }),
    ],
  },
  'own-season-pack-vs-batch': {
    torrents: [
      makeTorrent({
        infoHash: seededInfoHash('own-season-pack-vs-batch-pack'),
        name: '[iKaos] [SoM] Dragon Ball Z - S01 (001-039) v4 - [LEVEL SETS] Multi-Audio',
        files: range(1, 39).map((episode) =>
          makeFile(
            episodeFileName({
              series: 'Dragon Ball Z',
              episode,
              style: 'dot-number',
              variant: '.LEVELS.1080p.x264-iKaos [v4] [CRC]',
              folder: '[iKaos] [SoM] Dragon Ball Z - S01 (001-039) v4 - [LEVEL SETS] Multi-Audio',
            }),
            { length: 350_000_000 + episode * 1000 },
          ),
        ),
        status: 4,
        peersConnected: 22,
        present: false,
      }),
      makeTorrent({
        infoHash: seededInfoHash('own-season-pack-vs-batch-batch'),
        name: '[King Cold] Dragon Ball Z 1-291 English Dub 1080p Bluray x265',
        files: range(1, 291).map((episode) =>
          makeFile(
            episodeFileName({
              series: 'Dragon Ball Z',
              season: 1,
              episode,
              folder: '[King Cold] Dragon Ball Z 1-291 English Dub 1080p Bluray x265',
            }),
            { length: 150_000_000 + episode * 1000 },
          ),
        ),
        status: 4,
        peersConnected: 11,
        present: true,
      }),
    ],
  },
};

export const PRESETS = Object.freeze(
  Object.fromEntries(
    Object.entries(RAW_PRESETS).map(([name, spec]) => [name, normaliseScenario({ ...spec, name })]),
  ),
);

export function presetNames() {
  return Object.keys(PRESETS);
}

export function buildPreset(name) {
  if (!Object.hasOwn(PRESETS, name)) {
    fail(`buildPreset: unknown preset ${JSON.stringify(name)}`);
  }
  return structuredClone(PRESETS[name]);
}
