import { localPaths, unescapeMarkdown } from "./column-content.js";

const TOKEN = /`(?<code>[^`\n]+)`|(?<url>https?:\/\/[^\s\p{Cc}`<>]+)|(?<![\w!])(?<mr>!\d+)\b|(?<![\w&#])(?<issue>#\d+)\b|(?<![\w./@#-])(?<sha>[0-9a-f]{7,40})(?![\w-])/gu;
const WHOLE_URL = /^https?:\/\/[^\s\p{Cc}]+$/u;
const FILE = /^(?:\.\/)?(?<path>[\w@.-]+(?:\/[\w@.+-]+)*\.[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*)(?::(?<line>\d+))?$/u;
const BRANCH_LIKE = /^[\w.-]+\/[\w./-]+$/u;
const EXTENSION = /\.[A-Za-z0-9]*[A-Za-z]/u;
const TRAILING = `.,;:!?'"]}>`;
const encoded = (path) => path.split("/").map(encodeURIComponent).join("/");
const escaped = (text) => text.replaceAll(/[.*+?^${}()|[\]\\/]/gu, String.raw`\$&`);
function contextOf(contexts) {
  const [first, ...rest] = contexts.flatMap((context) => context ?? []);
  if (first === undefined || rest.some((other) => other.base !== first.base)) {
    return null;
  }
  return { ...first, branch: rest.every((other) => other.branch === first.branch) ? first.branch : null };
}
function trimmed(url) {
  let end = url.length;
  while (end > 0) {
    const last = url.charAt(end - 1);
    const unmatched = last === ")" && url.slice(0, end).split(")").length > url.slice(0, end).split("(").length;
    if (!TRAILING.includes(last) && !unmatched) {
      break;
    }
    end -= 1;
  }
  return url.slice(0, end);
}
const hasLetterAndDigit = (text) => /\d/u.test(text) && /[a-f]/u.test(text);
function numbered(token, web) {
  const dash = web.forge === "gitlab" ? "/-" : "";
  if (token.startsWith("!")) {
    return web.forge === "gitlab" ? `${web.base}/-/merge_requests/${token.slice(1)}` : null;
  }
  if (token.startsWith("#")) {
    return `${web.base}${web.forge === "gitlab" ? "/-/issues/" : "/pull/"}${token.slice(1)}`;
  }
  return /^[0-9a-f]{7,40}$/u.test(token) && hasLetterAndDigit(token) ? `${web.base}${dash}/commit/${token}` : null;
}
function fileUrl(token, web) {
  const file = FILE.exec(token)?.groups;
  const path = file?.["path"];
  if (path === undefined || path.startsWith("..") || web.branch === null) {
    return null;
  }
  const line = file?.["line"];
  return `${web.base}${web.forge === "gitlab" ? "/-" : ""}/blob/${encoded(web.branch)}/${encoded(path)}${line === undefined ? "" : `#L${line}`}`;
}
const isBranch = (token, web) => token === web.branch || BRANCH_LIKE.test(token) && !EXTENSION.test(token.slice(token.lastIndexOf("/")));
function coded(token, web) {
  if (WHOLE_URL.test(token)) {
    return token;
  }
  if (web === null) {
    return null;
  }
  const file = token === web.branch ? null : fileUrl(token, web);
  if (file !== null) {
    return file;
  }
  return isBranch(token, web) ? `${web.base}${web.forge === "gitlab" ? "/-" : ""}/tree/${encoded(token)}` : numbered(token, web);
}
function bare(text, web) {
  const branch = web?.branch ?? null;
  if (web === null || branch === null || /^[a-z]+$/u.test(branch)) {
    return [{ text: text.replaceAll("`", "") }];
  }
  const pieces = text.split(new RegExp(`(?<![\\w./-])(${escaped(branch)})(?![\\w/-])`, "u"));
  const url = coded(branch, web) ?? undefined;
  return pieces.flatMap((piece, at) => {
    if (piece === "") {
      return [];
    }
    return at % 2 === 1 && url !== undefined ? [{ text: piece, url }] : [{ text: piece.replaceAll("`", "") }];
  });
}
function referenceOf(match, web) {
  const { code, url } = match.groups ?? {};
  if (code !== undefined) {
    return { shown: code, target: coded(code, web), used: match[0].length };
  }
  if (url !== undefined) {
    return { shown: trimmed(url), target: trimmed(url), used: trimmed(url).length };
  }
  return { shown: match[0], target: web === null ? null : numbered(match[0], web), used: match[0].length };
}
export function linkify(text, contexts) {
  const web = contextOf(contexts);
  const segments = [];
  let at = 0;
  for (const match of text.matchAll(TOKEN)) {
    const { shown, target, used } = referenceOf(match, web);
    segments.push(...bare(text.slice(at, match.index), web), target === null ? { text: shown } : { text: shown, url: target });
    at = match.index + used;
  }
  return [...segments, ...bare(text.slice(at), web)];
}

const URL_PARTS = /^https?:\/\/([^/?#]+)([^?#]*)/;
const REQUEST = /\/merge_requests\/(\d+)\/?$/;
const COMMIT = /\/commits?\/([0-9a-f]{7,40})\/?$/i;
const SHA = /^[0-9a-f]{7,40}$/u;
const FILE_URL = /\/blob\//;
const ABSOLUTE_FILE = /^(?:\/[^\s]+|[A-Za-z]:\\[^\s]+)$/;

function shortUrl(url) {
  const match = URL_PARTS.exec(url);
  if (!match) return url;
  const [, host, path] = match;
  const mr = REQUEST.exec(path);
  if (mr) return `!${mr[1]}`;
  const commit = COMMIT.exec(path);
  if (commit) return commit[1].slice(0, 7);
  const parts = path.split("/").filter(Boolean);
  if (FILE_URL.test(path) && parts.length) return parts.at(-1);
  const visible = parts.slice(-2).join("/");
  return [host.split("@").at(-1), ...(parts.length > 2 ? ["…"] : []), visible].filter(Boolean).join("/");
}

function labelOf(piece, short) {
  if (short && piece.url === piece.text) return shortUrl(piece.url);
  if (short && SHA.test(piece.text) && hasLetterAndDigit(piece.text)) return piece.text.slice(0, 7);
  return localPaths(piece.text);
}

export function displayLinks(text, contexts, short) {
  const clean = unescapeMarkdown(text.replaceAll("**", ""));
  const pieces = linkify(clean, contexts).map((piece) => ({ ...piece, text: labelOf(piece, short) }));
  const file = clean.replaceAll("`", "").trim();
  return { pieces, fileTip: short && ABSOLUTE_FILE.test(file) && file !== localPaths(file) ? file : null };
}
