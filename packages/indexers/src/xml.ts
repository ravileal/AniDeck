/**
 * Dependency-free RSS 2.0 / Atom reader.
 *
 * Why hand-rolled: the feeds we need are flat (channel → item → leaf elements), so a full XML
 * parser would be a dependency for ~200 lines of scanning. This is a single-pass tokenizer that
 * builds a tiny element tree: tags, attributes, text, CDATA, comments, prolog and DOCTYPE are
 * handled; DTDs, processing instructions beyond `<?xml ?>`, entities beyond the five predefined
 * ones plus numeric references, and mixed-content ordering are not.
 *
 * Anything structurally wrong throws `MalformedXmlError` — callers must surface that as
 * `IndexerUnavailableError`, never as an empty result.
 *
 * The reader is split by responsibility; this file is the barrel that keeps the historical import
 * path (`./xml.js`) stable:
 *
 *   - `xml-entities` — `&amp;`-style reference decoding;
 *   - `xml-tags`     — opening-tag scanning and DOCTYPE skipping;
 *   - `xml-tree`     — the element walk (`parseXml`);
 *   - `xml-feed`     — RSS/Atom channel and entry mapping (`parseFeed`);
 *   - `xml-coerce`   — sizes, dates, integers, infohashes.
 */

export { MalformedXmlError } from './xml-errors.js';

export type { XmlElement } from './xml-tree.js';
export { parseXml } from './xml-tree.js';

export type { Feed, FeedEntry } from './xml-feed.js';
export { localName, parseFeed } from './xml-feed.js';

export { decodeEntities } from './xml-entities.js';

export {
  decodeBtih,
  nonEmpty,
  normaliseInfoHash,
  parseFeedDate,
  parseHumanSize,
  toIntOrNull,
} from './xml-coerce.js';
