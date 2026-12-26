import { inlineTokenPattern, readAttachmentToken } from '../../../shared/contracts/attachment.js';

// A re-pasted screenshot can have a new path. Don't count token bytes as shared prose.
function comparable(text) {
  const files = [];
  const body = text.replace(inlineTokenPattern, token => {
    files.push(readAttachmentToken(token)?.name ?? token);
    return '';
  }).replace(/\s+/g, '');
  return { body, files };
}

function isRevision(previous, next) {
  if (!previous || !next || previous.length < 8 || next.length < 8) return false;
  const { body: a, files } = comparable(previous);
  const { body: b, files: other } = comparable(next);
  if (a === b || files.length !== other.length || files.some((file, i) => file !== other[i])) return false;
  const short = Math.min(a.length, b.length), long = Math.max(a.length, b.length);
  if (short < 8 || short < long * .7) return false;
  let head = 0, tail = 0;
  while (head < short && a[head] === b[head]) head++;
  if (head === short) return true;
  while (head + tail < short && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  return head >= 4 && head + tail >= long * .85;
}

// Presentation only. Keep all member keys for scroll restoration, even for superseded drafts.
export function joinUserRuns(messages, start = 0, hidden = () => false) {
  const joined = new Map(), followers = new Map(), members = new Map(), revisions = new Set();
  let first = -1, parts;
  for (let index = start; index < messages.length; index++) {
    const message = messages[index];
    if (hidden(message)) continue;
    if (message.role !== 'user') { first = -1; continue; }
    if (first < 0 || !!messages[first].mainBot !== !!message.mainBot) { first = index; parts = [message.text]; continue; }
    // Judge edits by what is on screen: steps hidden between two messages don't separate them.
    if (isRevision(parts.at(-1), message.text)) {
      parts.pop();
      revisions.add(index);
    }
    parts.push(message.text);
    followers.set(index, first);
    if (!members.has(first)) {
      members.set(first, []);
      joined.set(first, { ...messages[first], userParts: parts });
    }
    members.get(first).push(index);
  }
  for (const message of joined.values()) message.text = message.userParts.join('\n');
  return { joined, followers, members, revisions };
}
