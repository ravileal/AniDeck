import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildPreset, normaliseScenario } from './scenario.mjs';

const HASH_RE = /^[0-9a-f]{40}$/;

const clone = (value) => structuredClone(value);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const findHashInFilename = (scenario, filename) => {
  if (typeof filename !== 'string') return null;
  const magnet = /[?&]xt=urn:btih:([0-9a-fA-F]{40})/.exec(filename);
  if (magnet) return magnet[1].toLowerCase();
  if (Object.hasOwn(scenario.aliases, filename)) return scenario.aliases[filename];
  if (HASH_RE.test(filename)) return filename;
  return null;
};

const extractAddHash = (scenario, args) => {
  const fromFilename = findHashInFilename(scenario, args.filename);
  if (fromFilename) return fromFilename;
  if (typeof args.metainfo === 'string') {
    if (HASH_RE.test(args.metainfo)) return args.metainfo;
    if (/^[0-9a-fA-F]{40}$/.test(args.metainfo)) return args.metainfo.toLowerCase();
  }
  return null;
};

const recomputeMetrics = (torrent) => {
  let totalSize = 0;
  let sizeWhenDone = 0;
  let leftUntilDone = 0;
  torrent.files.forEach((file, index) => {
    const stat = torrent.fileStats[index];
    stat.bytesCompleted = file.bytesCompleted;
    totalSize += file.length;
    if (stat.wanted) {
      sizeWhenDone += file.length;
      leftUntilDone += file.length - file.bytesCompleted;
    }
  });
  torrent.totalSize = totalSize;
  torrent.sizeWhenDone = sizeWhenDone;
  torrent.leftUntilDone = leftUntilDone;
  torrent.percentDone =
    sizeWhenDone === 0
      ? torrent.files.length === 0
        ? 0
        : 1
      : (sizeWhenDone - leftUntilDone) / sizeWhenDone;
};

const scaleFilesToPercent = (torrent, percentDone) => {
  torrent.files.forEach((file, index) => {
    if (torrent.fileStats[index].wanted) {
      file.bytesCompleted = Math.min(file.length, Math.round(file.length * percentDone));
    }
  });
  recomputeMetrics(torrent);
  torrent.percentDone = percentDone;
};

const updateQueuePositions = (state) => {
  state.order.forEach((hash, index) => {
    const torrent = state.torrents.get(hash);
    if (torrent) torrent.queuePosition = index;
  });
};

const createRuntimeTorrent = (definition, id, clockMs, overrides = {}) => {
  const metadataConfig = definition.metadata;
  const torrent = {
    id,
    definition,
    infoHash: definition.infoHash,
    name: overrides.name ?? definition.name,
    downloadDir: overrides.downloadDir ?? definition.downloadDir,
    status: overrides.status ?? definition.status,
    peersConnected: definition.peersConnected,
    rateDownload: definition.rateDownload,
    rateUpload: definition.rateUpload,
    addedDate: definition.addedDate,
    activityDate: definition.activityDate,
    error: definition.error,
    errorString: definition.errorString,
    labels: overrides.labels ? [...overrides.labels] : [...definition.labels],
    queuePosition: 0,
    downloadLimit: 0,
    downloadLimited: false,
    files: clone(definition.files),
    fileStats: clone(definition.fileStats),
    totalSize: definition.totalSize,
    sizeWhenDone: definition.sizeWhenDone,
    leftUntilDone: definition.leftUntilDone,
    percentDone: definition.percentDone,
    metadata: {
      pendingGets: 0,
      addedClockMs: clockMs,
      revealed: metadataConfig.never
        ? false
        : metadataConfig.afterGets === 0 && metadataConfig.afterMs === 0,
    },
  };
  recomputeMetrics(torrent);
  if (definition.percentDone !== undefined) torrent.percentDone = definition.percentDone;
  return torrent;
};

const addRuntimeTorrent = (state, definition, overrides = {}) => {
  const torrent = createRuntimeTorrent(definition, state.nextId, state.clockMs, overrides);
  state.nextId += 1;
  state.torrents.set(torrent.infoHash, torrent);
  state.order.push(torrent.infoHash);
  updateQueuePositions(state);
  applyTimeline(state, torrent);
  return torrent;
};

const applyTimelinePatch = (torrent, patch) => {
  for (const key of ['status', 'rateDownload', 'rateUpload', 'peersConnected', 'error']) {
    if (patch[key] !== undefined) torrent[key] = patch[key];
  }
  for (const key of ['errorString']) {
    if (patch[key] !== undefined) torrent[key] = patch[key];
  }
  for (const key of ['addedDate', 'activityDate']) {
    if (patch[key] !== undefined) torrent[key] = patch[key];
  }
  if (Array.isArray(patch.labels)) torrent.labels = [...patch.labels];
  if (Array.isArray(patch.files)) {
    for (const update of patch.files) {
      const file = torrent.files[update.index];
      if (!file) continue;
      if (update.length !== undefined) file.length = update.length;
      if (update.bytesCompleted !== undefined) {
        file.bytesCompleted = Math.min(file.length, update.bytesCompleted);
      }
      if (update.wanted !== undefined) torrent.fileStats[update.index].wanted = update.wanted;
    }
    recomputeMetrics(torrent);
    if (patch.percentDone !== undefined) scaleFilesToPercent(torrent, patch.percentDone);
  } else if (patch.percentDone !== undefined) {
    scaleFilesToPercent(torrent, patch.percentDone);
  }
};

const applyTimeline = (state, torrent) => {
  const elapsed = state.clockMs - torrent.metadata.addedClockMs;
  for (const event of torrent.definition.timeline) {
    if (event.atMs > elapsed) break;
    applyTimelinePatch(torrent, event.patch);
  }
};

const updateMetadataReveal = (state, torrent) => {
  const config = torrent.definition.metadata;
  if (torrent.metadata.revealed || config.never) return;
  if (torrent.metadata.pendingGets < config.afterGets) return;
  const elapsed = state.clockMs - torrent.metadata.addedClockMs;
  if (elapsed >= config.afterMs) torrent.metadata.revealed = true;
};

const maybeAdvanceMetadataOnGet = (state, torrent) => {
  const config = torrent.definition.metadata;
  if (torrent.metadata.revealed || config.never) return;
  if (torrent.metadata.pendingGets < config.afterGets) {
    torrent.metadata.pendingGets += 1;
    return;
  }
  updateMetadataReveal(state, torrent);
};

const buildInitialState = (scenario) => {
  const state = {
    scenario,
    clockMs: 0,
    torrents: new Map(),
    order: [],
    calls: [],
    removed: [],
    nextId: 1,
    sessionId: 'fake-session-1',
    sessionGeneration: 1,
    sessionSuccesses: 0,
    sessionFields: clone(scenario.session.fields),
    methodCallCounts: new Map(),
  };
  for (const definition of scenario.torrents) {
    if (definition.present) addRuntimeTorrent(state, definition);
  }
  return state;
};

const buildTorrentView = (torrent) => {
  const revealed = torrent.metadata.revealed;
  return {
    id: torrent.id,
    name: torrent.name,
    hashString: torrent.definition.reportedHash ?? torrent.infoHash,
    status: torrent.status,
    percentDone: revealed ? torrent.percentDone : 0,
    rateDownload: torrent.rateDownload,
    rateUpload: torrent.rateUpload,
    eta: -1,
    addedDate: torrent.addedDate,
    activityDate: torrent.activityDate,
    peersConnected: torrent.peersConnected,
    peersSendingToUs: torrent.peersConnected,
    peersGettingFromUs: 0,
    seedsConnected: torrent.peersConnected,
    seedsSendingToUs: torrent.peersConnected,
    trackers: [],
    trackerStats: [],
    error: torrent.error,
    errorString: torrent.errorString,
    downloadDir: torrent.downloadDir,
    labels: [...torrent.labels],
    files: revealed
      ? torrent.files.map((file) => ({
          name: file.name,
          length: file.length,
          bytesCompleted: file.bytesCompleted,
        }))
      : [],
    fileStats: revealed
      ? torrent.fileStats.map((stat) => ({
          wanted: stat.wanted,
          priority: stat.priority,
          bytesCompleted: stat.bytesCompleted,
        }))
      : [],
    wanted: revealed ? torrent.fileStats.map((stat) => (stat.wanted ? 1 : 0)) : [],
    priorities: revealed ? torrent.fileStats.map((stat) => stat.priority) : [],
    queuePosition: torrent.queuePosition,
    bandwidthPriority: 0,
    leftUntilDone: revealed ? torrent.leftUntilDone : torrent.totalSize,
    sizeWhenDone: revealed ? torrent.sizeWhenDone : torrent.totalSize,
    totalSize: torrent.totalSize,
    doneDate: revealed && torrent.percentDone >= 1 ? torrent.activityDate : 0,
    startDate: torrent.addedDate,
    isFinished: revealed && torrent.percentDone >= 1,
    metadataPercentComplete: revealed ? 1 : 0,
    magnetLink: `magnet:?xt=urn:btih:${torrent.infoHash}&dn=${encodeURIComponent(torrent.name)}`,
    comment: '',
    creator: 'fake-transmission',
    dateCreated: torrent.addedDate,
    isPrivate: false,
    pieceCount: 0,
    pieceSize: 0,
    downloadLimit: torrent.downloadLimit,
    downloadLimited: torrent.downloadLimited,
  };
};

const torrentStateView = (state, torrent) => ({
  ...buildTorrentView(torrent),
  infoHash: torrent.infoHash,
});

const stateSnapshot = (state) => ({
  clockMs: state.clockMs,
  sessionId: state.sessionId,
  torrents: state.order.map((hash) => torrentStateView(state, state.torrents.get(hash))),
  calls: clone(state.calls),
  removed: clone(state.removed),
});

const summaryOf = (torrent) => ({
  id: torrent.id,
  name: torrent.name,
  hashString: torrent.definition.reportedHash ?? torrent.infoHash,
});

const resolveSelectedTorrents = (state, args) => {
  const ids = args.ids;
  if (ids === undefined || ids === null) {
    return state.order.map((hash) => state.torrents.get(hash));
  }
  const list = Array.isArray(ids) ? ids : [ids];
  const selected = [];
  for (const id of list) {
    let torrent;
    if (typeof id === 'number') {
      torrent = [...state.torrents.values()].find((candidate) => candidate.id === id);
    } else if (typeof id === 'string') {
      torrent = state.torrents.get(id);
    }
    if (torrent && !selected.includes(torrent)) selected.push(torrent);
  }
  return selected;
};

const projectFields = (view, fields) => {
  const projected = {};
  for (const field of fields) {
    if (typeof field === 'string' && Object.hasOwn(view, field)) {
      projected[field] = view[field];
    }
  }
  return projected;
};

const methodTorrentGet = (state, args) => {
  if (!Array.isArray(args.fields)) {
    return { result: 'no fields specified', arguments: {} };
  }
  const selected = resolveSelectedTorrents(state, args);
  for (const torrent of selected) maybeAdvanceMetadataOnGet(state, torrent);
  const torrents = selected.map((torrent) => projectFields(buildTorrentView(torrent), args.fields));
  return { result: 'success', arguments: { torrents } };
};

const syntheticDefinitionFromTemplate = (template, hash, name) => ({
  ...clone(template),
  infoHash: hash,
  name: name ?? template.name ?? hash,
  reportedHash: template.reportedHash ?? null,
  present: true,
});

const methodTorrentAdd = (state, args) => {
  const hash = extractAddHash(state.scenario, args);
  if (!hash) return { result: 'invalid or corrupt torrent file', arguments: {} };

  const definition = state.scenario.torrents.find((item) => item.infoHash === hash);
  if (definition) {
    if (definition.add.error) return { result: definition.add.error, arguments: {} };
    const effectiveHash = definition.add.remap ?? definition.infoHash;
    const existing =
      state.torrents.get(effectiveHash) ??
      state.torrents.get(definition.infoHash) ??
      state.torrents.get(hash);
    if (existing) {
      return { result: 'success', arguments: { 'torrent-duplicate': summaryOf(existing) } };
    }
    if (definition.add.duplicate) {
      return {
        result: 'success',
        arguments: {
          'torrent-duplicate': {
            id: 0,
            name: definition.name,
            hashString: definition.reportedHash ?? definition.infoHash,
          },
        },
      };
    }
    const targetDefinition =
      effectiveHash === definition.infoHash
        ? definition
        : { ...definition, infoHash: effectiveHash };
    const added = addRuntimeTorrent(state, targetDefinition, {
      status: args.paused === true ? 0 : targetDefinition.status,
      downloadDir: args['download-dir'] ?? targetDefinition.downloadDir,
      labels: Array.isArray(args.labels) ? args.labels : targetDefinition.labels,
    });
    return { result: 'success', arguments: { 'torrent-added': summaryOf(added) } };
  }

  const existing = state.torrents.get(hash);
  if (existing) {
    return { result: 'success', arguments: { 'torrent-duplicate': summaryOf(existing) } };
  }
  if (!state.scenario.addTemplate) {
    return { result: 'invalid or corrupt torrent file', arguments: {} };
  }
  const template = state.scenario.addTemplate;
  const definitionFromTemplate = syntheticDefinitionFromTemplate(
    template,
    hash,
    typeof args.name === 'string' ? args.name : template.name,
  );
  const added = addRuntimeTorrent(state, definitionFromTemplate, {
    status: args.paused === true ? 0 : template.status,
    downloadDir: args['download-dir'] ?? template.downloadDir,
    labels: Array.isArray(args.labels) ? args.labels : template.labels,
  });
  return { result: 'success', arguments: { 'torrent-added': summaryOf(added) } };
};

const FILE_INDEX_LISTS = [
  'files-wanted',
  'files-unwanted',
  'priority-high',
  'priority-normal',
  'priority-low',
  'priority-off',
];

const validateFileIndexLists = (selected, args) => {
  for (const key of FILE_INDEX_LISTS) {
    if (args[key] === undefined) continue;
    if (!Array.isArray(args[key])) return `${key} must be an array`;
    for (const torrent of selected) {
      for (const index of args[key]) {
        if (!Number.isInteger(index) || index < 0 || index >= torrent.files.length) {
          return `invalid file index ${JSON.stringify(index)} for ${key}`;
        }
      }
    }
  }
  return null;
};

const moveTorrentTo = (state, hash, position) => {
  const currentIndex = state.order.indexOf(hash);
  if (currentIndex === -1) return;
  state.order.splice(currentIndex, 1);
  const target = Math.max(0, Math.min(state.order.length, position));
  state.order.splice(target, 0, hash);
  updateQueuePositions(state);
};

const applyTorrentSet = (state, torrent, args) => {
  const setWanted = (indices, wanted) => {
    if (!Array.isArray(indices)) return;
    for (const index of indices) torrent.fileStats[index].wanted = wanted;
  };
  setWanted(args['files-wanted'], true);
  setWanted(args['files-unwanted'], false);
  const setPriority = (indices, priority, alsoUnwanted = false) => {
    if (!Array.isArray(indices)) return;
    for (const index of indices) {
      torrent.fileStats[index].priority = priority;
      if (alsoUnwanted) torrent.fileStats[index].wanted = false;
    }
  };
  setPriority(args['priority-high'], 1);
  setPriority(args['priority-normal'], 0);
  setPriority(args['priority-low'], -1);
  setPriority(args['priority-off'], -2, true);
  if (Array.isArray(args.labels)) torrent.labels = [...args.labels];
  if (typeof args.downloadLimit === 'number') torrent.downloadLimit = args.downloadLimit;
  if (typeof args.downloadLimited === 'boolean') torrent.downloadLimited = args.downloadLimited;
  recomputeMetrics(torrent);
  if (Number.isInteger(args.queuePosition))
    moveTorrentTo(state, torrent.infoHash, args.queuePosition);
};

const methodTorrentSet = (state, args) => {
  const selected = resolveSelectedTorrents(state, args);
  const error = validateFileIndexLists(selected, args);
  if (error) return { result: error, arguments: {} };
  if (
    args.queuePosition !== undefined &&
    (!Number.isInteger(args.queuePosition) || args.queuePosition < 0)
  ) {
    return { result: 'invalid queue position', arguments: {} };
  }
  if (args.labels !== undefined && !Array.isArray(args.labels)) {
    return { result: 'labels must be an array', arguments: {} };
  }
  for (const torrent of selected) applyTorrentSet(state, torrent, args);
  return { result: 'success', arguments: {} };
};

const methodTorrentStart = (state, args) => {
  for (const torrent of resolveSelectedTorrents(state, args)) {
    if (torrent.status === 0) {
      torrent.status = torrent.percentDone >= 1 ? 6 : 4;
    }
  }
  return { result: 'success', arguments: {} };
};

const methodTorrentStop = (state, args) => {
  for (const torrent of resolveSelectedTorrents(state, args)) {
    torrent.status = 0;
  }
  return { result: 'success', arguments: {} };
};

const methodTorrentRemove = (state, args) => {
  const selected = resolveSelectedTorrents(state, args);
  for (const torrent of selected) {
    if (torrent.definition.remove.refused) {
      return { result: torrent.definition.remove.error, arguments: {} };
    }
  }
  const deleteLocalData = args['delete-local-data'] === true;
  for (const torrent of selected) {
    state.torrents.delete(torrent.infoHash);
    state.order = state.order.filter((hash) => hash !== torrent.infoHash);
    state.removed.push({ infoHash: torrent.infoHash, deleteLocalData });
  }
  updateQueuePositions(state);
  return { result: 'success', arguments: {} };
};

const moveSelected = (state, args, mode) => {
  const selected = resolveSelectedTorrents(state, args);
  const moving = selected.map((torrent) => torrent.infoHash);
  if (moving.length === 0) return { result: 'success', arguments: {} };
  if (mode === 'top') {
    state.order = [...moving, ...state.order.filter((hash) => !moving.includes(hash))];
  } else if (mode === 'bottom') {
    state.order = [...state.order.filter((hash) => !moving.includes(hash)), ...moving];
  } else if (mode === 'up') {
    const indices = moving
      .map((hash) => state.order.indexOf(hash))
      .filter((index) => index >= 0)
      .sort((a, b) => a - b);
    for (const index of indices) {
      if (index > 0) {
        [state.order[index - 1], state.order[index]] = [state.order[index], state.order[index - 1]];
      }
    }
  } else if (mode === 'down') {
    const indices = moving
      .map((hash) => state.order.indexOf(hash))
      .filter((index) => index >= 0)
      .sort((a, b) => b - a);
    for (const index of indices) {
      if (index < state.order.length - 1) {
        [state.order[index + 1], state.order[index]] = [state.order[index], state.order[index + 1]];
      }
    }
  }
  updateQueuePositions(state);
  return { result: 'success', arguments: {} };
};

const methodSessionGet = (state) => ({
  result: 'success',
  arguments: clone(state.sessionFields),
});

const methodSessionSet = (state, args) => {
  for (const [key, value] of Object.entries(args)) state.sessionFields[key] = clone(value);
  return { result: 'success', arguments: {} };
};

const methodFreeSpace = (state, args) => ({
  result: 'success',
  arguments: {
    path: typeof args.path === 'string' ? args.path : '/downloads',
    'size-bytes': state.scenario.freeSpace,
  },
});

const executeMethod = (state, method, args) => {
  switch (method) {
    case 'torrent-get':
      return methodTorrentGet(state, args);
    case 'torrent-add':
      return methodTorrentAdd(state, args);
    case 'torrent-set':
      return methodTorrentSet(state, args);
    case 'torrent-start':
    case 'torrent-start-now':
      return methodTorrentStart(state, args);
    case 'torrent-stop':
      return methodTorrentStop(state, args);
    case 'torrent-remove':
      return methodTorrentRemove(state, args);
    case 'queue-move-top':
      return moveSelected(state, args, 'top');
    case 'queue-move-up':
      return moveSelected(state, args, 'up');
    case 'queue-move-down':
      return moveSelected(state, args, 'down');
    case 'queue-move-bottom':
      return moveSelected(state, args, 'bottom');
    case 'session-get':
      return methodSessionGet(state);
    case 'session-set':
      return methodSessionSet(state, args);
    case 'free-space':
      return methodFreeSpace(state, args);
    default:
      return { result: 'unknown method', arguments: {} };
  }
};

const readRequestBody = (request) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });

const sendJson = (response, status, payload, extraHeaders = {}) => {
  if (response.destroyed) return;
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  response.end(body);
};

const sendText = (response, status, body, extraHeaders = {}) => {
  if (response.destroyed) return;
  response.writeHead(status, {
    'content-type': 'text/plain',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  response.end(body);
};

const applyControlPatch = (state, hash, patch) => {
  const torrent = state.torrents.get(hash);
  if (!torrent) return null;
  if (patch.removed === true) {
    state.torrents.delete(hash);
    state.order = state.order.filter((item) => item !== hash);
    updateQueuePositions(state);
    return torrent;
  }
  for (const key of ['status', 'peersConnected', 'error']) {
    if (Number.isInteger(patch[key])) torrent[key] = patch[key];
  }
  for (const key of ['rateDownload', 'rateUpload', 'addedDate', 'activityDate']) {
    if (typeof patch[key] === 'number' && Number.isFinite(patch[key])) torrent[key] = patch[key];
  }
  if (typeof patch.errorString === 'string') torrent.errorString = patch.errorString;
  if (Array.isArray(patch.labels)) torrent.labels = [...patch.labels];
  if (typeof patch.percentDone === 'number' && patch.percentDone >= 0 && patch.percentDone <= 1) {
    scaleFilesToPercent(torrent, patch.percentDone);
  }
  return torrent;
};

const handleControl = async (stateRef, request, response, pathname) => {
  if (pathname === '/__control/state' && request.method === 'GET') {
    sendJson(response, 200, stateSnapshot(stateRef.state));
    return;
  }
  if (pathname === '/__control/reset' && request.method === 'POST') {
    stateRef.state = buildInitialState(stateRef.scenario);
    sendJson(response, 200, stateSnapshot(stateRef.state));
    return;
  }
  if (pathname === '/__control/advance' && request.method === 'POST') {
    let payload;
    try {
      payload = JSON.parse((await readRequestBody(request)) || '{}');
    } catch {
      sendJson(response, 400, { error: 'invalid JSON body' });
      return;
    }
    if (typeof payload.ms !== 'number' || !Number.isFinite(payload.ms) || payload.ms < 0) {
      sendJson(response, 400, { error: 'ms must be a non-negative number' });
      return;
    }
    stateRef.state.clockMs += payload.ms;
    for (const hash of stateRef.state.order) {
      const torrent = stateRef.state.torrents.get(hash);
      if (!torrent) continue;
      applyTimeline(stateRef.state, torrent);
      updateMetadataReveal(stateRef.state, torrent);
    }
    sendJson(response, 200, stateSnapshot(stateRef.state));
    return;
  }
  const torrentMatch = /^\/__control\/torrents\/([^/]+)$/.exec(pathname);
  if (torrentMatch && request.method === 'POST') {
    const hash = decodeURIComponent(torrentMatch[1]);
    let payload;
    try {
      payload = JSON.parse((await readRequestBody(request)) || '{}');
    } catch {
      sendJson(response, 400, { error: 'invalid JSON body' });
      return;
    }
    const patched = applyControlPatch(stateRef.state, hash, payload);
    if (!patched) {
      sendJson(response, 404, { error: 'unknown torrent' });
      return;
    }
    sendJson(response, 200, stateSnapshot(stateRef.state));
    return;
  }
  sendJson(response, 404, { error: 'unknown control endpoint' });
};

const handleRpc = async (stateRef, request, response) => {
  const scenario = stateRef.scenario;
  if (scenario.auth) {
    const expected = `Basic ${Buffer.from(
      `${scenario.auth.username}:${scenario.auth.password}`,
    ).toString('base64')}`;
    if (request.headers.authorization !== expected) {
      sendText(response, 401, 'Unauthorized', { 'www-authenticate': 'Basic realm="Transmission"' });
      return;
    }
  }
  const state = stateRef.state;
  if (request.headers['x-transmission-session-id'] !== state.sessionId) {
    response.writeHead(409, { 'x-transmission-session-id': state.sessionId });
    response.end();
    return;
  }

  const raw = await readRequestBody(request);
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    sendJson(response, 400, { result: 'invalid JSON', arguments: {} });
    return;
  }
  if (payload === null || typeof payload !== 'object' || typeof payload.method !== 'string') {
    sendJson(response, 200, { result: 'invalid request', arguments: {} });
    return;
  }
  const method = payload.method;
  const args =
    payload.arguments !== null &&
    typeof payload.arguments === 'object' &&
    !Array.isArray(payload.arguments)
      ? payload.arguments
      : {};
  const argsSnapshot = clone(args);
  const seq = state.calls.length + 1;
  const methodCount = (state.methodCallCounts.get(method) ?? 0) + 1;
  state.methodCallCounts.set(method, methodCount);
  const matchingFault = state.scenario.faults.find((fault) => {
    if (fault.method !== '*' && fault.method !== method) return false;
    if (fault.onCall === null) return true;
    return fault.onCall === (fault.method === '*' ? seq : methodCount);
  });

  if (matchingFault) {
    if (matchingFault.kind === 'delay') {
      await sleep(matchingFault.delayMs);
    } else if (matchingFault.kind === 'http-500') {
      state.calls.push({
        seq,
        method,
        arguments: argsSnapshot,
        outcome: 'fault:http-500',
      });
      sendText(response, matchingFault.status, 'Internal Server Error');
      return;
    } else if (matchingFault.kind === 'result-error') {
      state.calls.push({
        seq,
        method,
        arguments: argsSnapshot,
        outcome: matchingFault.result,
      });
      sendJson(response, 200, { result: matchingFault.result, arguments: {} });
      return;
    } else if (matchingFault.kind === 'invalid-json') {
      state.calls.push({
        seq,
        method,
        arguments: argsSnapshot,
        outcome: 'fault:invalid-json',
      });
      sendText(response, 200, '{invalid-json');
      return;
    } else if (matchingFault.kind === 'disconnect') {
      state.calls.push({
        seq,
        method,
        arguments: argsSnapshot,
        outcome: 'fault:disconnect',
      });
      request.socket.destroy();
      return;
    }
  }

  let result;
  try {
    result = executeMethod(state, method, args);
  } catch (error) {
    result = {
      result: `error: ${error instanceof Error ? error.message : String(error)}`,
      arguments: {},
    };
  }
  state.calls.push({ seq, method, arguments: argsSnapshot, outcome: result.result });
  if (result.result === 'success') {
    state.sessionSuccesses += 1;
    const rotateEvery = state.scenario.session.rotateEvery;
    if (rotateEvery !== null && state.sessionSuccesses % rotateEvery === 0) {
      state.sessionGeneration += 1;
      state.sessionId = `fake-session-${state.sessionGeneration}`;
    }
  }
  sendJson(response, 200, {
    result: result.result,
    arguments: result.arguments ?? {},
  });
};

export async function createFakeTransmission({
  scenario,
  host = '127.0.0.1',
  port = 0,
  quiet = true,
} = {}) {
  const normalised =
    typeof scenario === 'string'
      ? buildPreset(scenario)
      : normaliseScenario(scenario ?? { torrents: [] });
  const stateRef = { scenario: normalised, state: buildInitialState(normalised) };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://${host}`);
    const handler = url.pathname.startsWith('/__control/')
      ? handleControl(stateRef, request, response, url.pathname)
      : url.pathname === '/transmission/rpc' && request.method === 'POST'
        ? handleRpc(stateRef, request, response)
        : Promise.resolve(sendJson(response, 404, { error: 'not found' }));
    handler.catch((error) => {
      if (!response.headersSent) {
        sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
      } else {
        response.destroy();
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const boundPort = typeof address === 'object' && address ? address.port : port;
  const baseUrl = `http://${host}:${boundPort}`;
  let closed = false;

  const control = async (pathname, method = 'GET', body) => {
    const init = { method, headers: {} };
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await fetch(
      `${baseUrl}${pathname.startsWith('/') ? pathname : `/${pathname}`}`,
      init,
    );
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  };

  const rpcRaw = async (body, headers = {}) => {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    const response = await fetch(`${baseUrl}/transmission/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: payload,
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      text,
      json,
    };
  };

  return {
    url: baseUrl,
    port: boundPort,
    state: () => stateSnapshot(stateRef.state),
    control,
    advance: (ms) => control('/__control/advance', 'POST', { ms }),
    rpcRaw,
    close: async () => {
      if (closed) return;
      closed = true;
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const USAGE = `Usage: node tests/fake-transmission/server.mjs --scenario <preset|file.json> [--port 0] [--port-file <file>] [--host 127.0.0.1] [--quiet]`;

const parseCliArgs = (argv) => {
  const options = {
    scenario: null,
    port: 0,
    portFile: null,
    host: '127.0.0.1',
    quiet: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--quiet') options.quiet = true;
    else if (arg === '--scenario') options.scenario = argv[++index];
    else if (arg === '--port') options.port = Number(argv[++index]);
    else if (arg === '--port-file') options.portFile = argv[++index];
    else if (arg === '--host') options.host = argv[++index];
    else throw new Error(`unknown argument ${arg}`);
  }
  if (!options.help) {
    if (!options.scenario) throw new Error('--scenario is required');
    if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
      throw new Error('--port must be an integer between 0 and 65535');
    }
  }
  return options;
};

const loadScenario = (value) => {
  if (fs.existsSync(value)) {
    return JSON.parse(fs.readFileSync(value, 'utf8'));
  }
  if (value.endsWith('.json')) {
    throw new Error(`scenario file not found: ${value}`);
  }
  return value;
};

const runCli = async () => {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${USAGE}\n`);
    process.exit(2);
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  let scenario;
  try {
    scenario = loadScenario(options.scenario);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }
  const server = await createFakeTransmission({
    scenario,
    host: options.host,
    port: options.port,
    quiet: options.quiet,
  });
  if (options.portFile) {
    const portFile = path.resolve(options.portFile);
    fs.mkdirSync(path.dirname(portFile), { recursive: true });
    const tempFile = `${portFile}.${process.pid}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify({ port: server.port, url: server.url }));
    fs.renameSync(tempFile, portFile);
  }
  process.stdout.write(`READY ${server.url}\n`);
  if (!options.quiet) {
    process.stderr.write(`fake-transmission listening on ${server.url}\n`);
  }
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server
      .close()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
};

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isMain) {
  runCli().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    process.exit(1);
  });
}
