/**
 * Release-title tokens shared by the parser: the file extension a title may end with and the
 * technical vocabulary a bracketed/suffixed token must not be confused with.
 *
 * `detectGroup` is deliberately conservative (see `parse.ts`): only a leading `[Group]` /
 * `【Group】` token or a trailing `-GROUP` suffix can name a group, and a token that is really a
 * video/audio/format label (`[1080p]`, `[BD]`, `[Multi-Subs]`, …) is never promoted.
 */

export const EXTENSION_RE = /\.(?:mkv|mp4|m4v|avi|mov|webm|ts|zip|rar|7z|torrent)$/i;

/** Technical tokens that must never become a group name. */
const TECHNICAL_TOKEN_RE =
  /^(?:s\d{1,2}(?:e\d{1,4})?|\d{1,4}v\d{1,2}|\d{3,4}[pi]|\d+(?:bit|bits|ch)|hi10p?|av1|h\.?26[45]|hevc\d*|x26[45]|avc|aac\d*|flac|opus|ac3|eac3|dts|mp3|truehd|ddp?\d*|bd|bdrip|bdremux|blu-?ray|bdmv|web|webrip|web-?dl|webdl|tv|tvrip|hdtv|dvd|dvdrip|dvd5|dvd9|pt-?br|ptbr|multi(?:-?(?:subs?|audio))?|dual(?:-?audio)?|audio|eng(?:lish)?|jpn|japanese|raw|sub(?:s|bed)?|dub(?:bed)?)$/i;

export function isTechnicalToken(token: string): boolean {
  const trimmed = token.trim();
  if (trimmed === '' || /^\d+$/.test(trimmed)) return true;
  return TECHNICAL_TOKEN_RE.test(trimmed);
}

/**
 * Leading `[Group]`/`【Group】`, else a conservative `-GROUP` suffix. A leading technical bracket
 * (`[1080p]`, `[BD]`, …) is skipped instead of being mistaken for a group.
 */
export function detectGroup(title: string): string | null {
  const leading = /^\s*(?:\[|【)([^\]】]+)(?:\]|】)/.exec(title);
  if (leading !== null) {
    const token = leading[1]!.trim();
    if (!isTechnicalToken(token)) return token;
  }

  const stem = title.replace(EXTENSION_RE, '').trim();
  // A suffix may be preceded by whitespace/bracket, or glued to a codec token (`x265-KAF`) — the
  // digit guard keeps `WEB-DL` and `Dual-Audio` out of group detection.
  const suffix = /(?:^|[\s\])】]|\d)\s?-\s?([A-Za-z0-9][A-Za-z0-9._+-]*)\s*$/.exec(stem);
  if (suffix === null) return null;

  const token = suffix[1]!;
  // A group suffix carries a shape a plain title word does not: an upper-case run, a digit or a
  // separator (`Erai-raws`, `SubsPlease`, `DBD-Raws`). Lower-case dictionary words are rejected.
  const looksLikeGroup = /[A-Z0-9+_-]/.test(token) && !/^v\d+$/i.test(token);
  if (token.length < 2 || isTechnicalToken(token) || !looksLikeGroup) return null;
  return token;
}
