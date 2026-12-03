import { createHash } from 'node:crypto';

export const maxRecentSexualCues = 64;

const quotedOrUncertain = /[?？\u0060"“”‘「」『』《》]|(^|\s)'[^']+'(?=\s|[.!;]|$)|(?:如果|假如|要是|比如|例如|翻译|举例|开玩笑|测试|台词|歌词|小说|是什么意思|以前|曾经|他说|她说|转述)|\b(?:if|suppose|translate|example|just kidding|quotation|lyrics|fiction|used to|he said|she said|they said)\b/u;
const negative = /(?:不想|不要|不愿|不希望|不可以|没兴趣|别这样|停下|算了|拒绝)|\b(?:no|not|never|stop|don't|can't|won't)\b/u;

function normalize(text) {
  return text.normalize('NFKC').replace(/’/gu, "'").toLowerCase().replace(/[\t ]+/gu, ' ').trim();
}

export function createSexualCueMatcher(phrases) {
  const known = new Set(phrases.map(normalize));
  return (text) => {
    if (typeof text !== 'string' || text.length > 2000) return false;
    const normalized = normalize(text);
    if (quotedOrUncertain.test(normalized) || negative.test(normalized)) return false;
    return normalized.split(/[.!;。！；\r\n]+/u).some((clause) => known.has(clause.trim()));
  };
}

export function recordSexualCue(checkpoint, { sessionId, messageId, text }, matches) {
  if (!checkpoint.active || !sessionId || checkpoint.boundSessionId !== sessionId
    || typeof messageId !== 'string' || !messageId || !matches(text)) return null;
  const hash = createHash('sha256').update(sessionId).update('\0').update(messageId).digest('hex');
  const recent = checkpoint.recentSexualCueIds ?? [];
  if (recent.includes(hash)) return null;
  return {
    ...checkpoint,
    pendingSexualCue: true,
    recentSexualCueIds: [...recent, hash].slice(-maxRecentSexualCues),
  };
}
