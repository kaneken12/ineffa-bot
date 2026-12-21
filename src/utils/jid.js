/**
 * Utilitaires pour normaliser les identifiants WhatsApp (JID / LID / numéros).
 */

export function normalizeJid(jid) {
  if (!jid || typeof jid !== 'string') return '';
  const [left, server] = jid.split('@');
  if (!server) return jid.trim();
  // Retire le suffixe multi-device (ex: 237699000000:12@s.whatsapp.net -> 237699000000@s.whatsapp.net)
  const cleanLeft = left.split(':')[0].trim();
  return `${cleanLeft}@${server.trim()}`;
}

export function extractNumber(jid) {
  if (!jid || typeof jid !== 'string') return '';
  const normalized = normalizeJid(jid);
  return normalized.split('@')[0].replace(/\D/g, '');
}

export function phoneToJid(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return `${digits}@s.whatsapp.net`;
}

export function isGroupJid(jid) {
  return typeof jid === 'string' && jid.endsWith('@g.us');
}

export function isSameUser(jidA, jidB) {
  if (!jidA || !jidB) return false;
  const a = normalizeJid(jidA);
  const b = normalizeJid(jidB);
  if (a === b) return true;
  const numA = extractNumber(a);
  const numB = extractNumber(b);
  return Boolean(numA && numB && numA === numB && a.split('@')[1] === b.split('@')[1]);
}

/**
 * Construit l'ensemble de tous les identifiants connus du bot (JID + LID).
 */
export function getBotIdentifiers(sockUser) {
  const ids = new Set();
  if (!sockUser) return ids;
  if (sockUser.id) ids.add(normalizeJid(sockUser.id));
  if (sockUser.lid) ids.add(normalizeJid(sockUser.lid));
  return ids;
}

/**
 * Vérifie si un identifiant appartient au bot (supporte JID et LID).
 */
export function isBotId(targetJid, botIds) {
  if (!targetJid || !botIds) return false;
  const normalized = normalizeJid(targetJid);
  if (botIds.has(normalized)) return true;
  for (const bid of botIds) {
    if (isSameUser(normalized, bid)) return true;
  }
  return false;
}

/**
 * Retourne le JID de l'expéditeur dans un message Baileys.
 */
export function getSenderJid(msg) {
  if (!msg?.key) return '';
  const remote = msg.key.remoteJid || '';
  if (isGroupJid(remote)) {
    return normalizeJid(msg.key.participant || msg.participant || '');
  }
  return normalizeJid(remote);
}

/**
 * Formatte une mention @numéro lisible.
 */
export function formatMentionTag(jid) {
  const user = extractNumber(jid) || normalizeJid(jid).split('@')[0];
  return `@${user}`;
}
