import {
  extractNumber,
  formatMentionTag,
  getBotIdentifiers,
  isBotId,
  isGroupJid,
  isSameUser,
  normalizeJid,
  phoneToJid,
} from '../utils/jid.js';

/**
 * Inspecte les droits administrateur du sender et du bot dans un groupe.
 */
export function evaluateGroupPermissions(groupMeta, senderJid, botUser, ownerNumbers = []) {
  const senderNum = extractNumber(senderJid);
  const isOwner = Boolean(senderNum && ownerNumbers.includes(senderNum));
  const botIds = getBotIdentifiers(botUser);

  const participants = groupMeta?.participants || [];
  let senderParticipant = null;
  let botParticipant = null;

  for (const p of participants) {
    const pid = normalizeJid(p.id || '');
    const plid = normalizeJid(p.lid || '');

    if (!senderParticipant && (isSameUser(senderJid, pid) || (plid && isSameUser(senderJid, plid)))) {
      senderParticipant = p;
    }
    if (!botParticipant && (isBotId(pid, botIds) || (plid && isBotId(plid, botIds)))) {
      botParticipant = p;
    }
  }

  const senderIsAdmin = Boolean(isOwner || senderParticipant?.admin === 'admin' || senderParticipant?.admin === 'superadmin');
  const botIsAdmin = Boolean(botParticipant?.admin === 'admin' || botParticipant?.admin === 'superadmin');

  return {
    isOwner,
    senderIsAdmin,
    botIsAdmin,
    senderParticipant,
    botParticipant,
    participants,
  };
}

/**
 * Vérification commune avant toute action d'administration.
 */
function guardAdminAction(chatId, perms, { requireBotAdmin = true } = {}) {
  if (!isGroupJid(chatId)) {
    return { ok: false, error: 'Cette commande fonctionne uniquement dans un groupe WhatsApp.' };
  }
  if (!perms.senderIsAdmin) {
    return {
      ok: false,
      error: 'Accès refusé. Mon protocole de sécurité réserve cette action aux administrateurs du groupe.',
    };
  }
  if (requireBotAdmin && !perms.botIsAdmin) {
    return {
      ok: false,
      error: 'Impossible d’exécuter cette opération : je dois d’abord être nommée administratrice de ce groupe.',
    };
  }
  return { ok: true };
}

/**
 * Résout une liste de cibles JID à partir de mentions explicites et/ou de numéros bruts.
 */
export function resolveTargetJids({ mentionedJids = [], rawArgs = [], quotedSender = null } = {}) {
  const targets = new Set();
  for (const m of mentionedJids) {
    const n = normalizeJid(m);
    if (n) targets.add(n);
  }
  for (const arg of rawArgs) {
    // Ignore les @mentions déjà résolues si pas de numéro propre
    const jid = phoneToJid(arg);
    if (jid) targets.add(jid);
  }
  if (targets.size === 0 && quotedSender) {
    targets.add(normalizeJid(quotedSender));
  }
  return [...targets];
}

/**
 * Actions de gestion de groupe WhatsApp (utilisables par commandes !... ET par Gemini).
 */
export const groupActions = {
  async addMembers({ sock, chatId, perms, targets }) {
    const check = guardAdminAction(chatId, perms, { requireBotAdmin: true });
    if (!check.ok) return check;
    if (!targets || targets.length === 0) {
      return { ok: false, error: 'Aucun numéro valide fourni. Exemple : `!add 2376XXXXXXXX`.' };
    }

    const res = await sock.groupParticipantsUpdate(chatId, targets, 'add');
    const summary = (res || []).map((r) => {
      const code = String(r.status);
      if (code === '200') return `${formatMentionTag(r.jid)} : ajouté`;
      if (code === '403') return `${formatMentionTag(r.jid)} : confidentialité bloquée (invitation privée requise)`;
      if (code === '409') return `${formatMentionTag(r.jid)} : déjà dans le groupe`;
      if (code === '408') return `${formatMentionTag(r.jid)} : a quitté récemment`;
      return `${formatMentionTag(r.jid)} : échec (code ${code})`;
    });
    return {
      ok: true,
      action: 'add',
      details: summary,
      mentions: targets,
      message: `Rapport d'intégration :\n${summary.map((s) => `• ${s}`).join('\n')}`,
    };
  },

  async removeMembers({ sock, chatId, perms, targets, botUser }) {
    const check = guardAdminAction(chatId, perms, { requireBotAdmin: true });
    if (!check.ok) return check;
    const botIds = getBotIdentifiers(botUser);
    const filtered = (targets || []).filter((t) => !isBotId(t, botIds));
    if (filtered.length === 0) {
      return { ok: false, error: 'Mentionne ou cite le membre à retirer (je ne peux pas me retirer moi-même).' };
    }

    await sock.groupParticipantsUpdate(chatId, filtered, 'remove');
    return {
      ok: true,
      action: 'remove',
      mentions: filtered,
      message: `Mode purificateur exécuté. ${filtered.map(formatMentionTag).join(', ')} a été retiré(e) du groupe.`,
    };
  },

  async promoteMembers({ sock, chatId, perms, targets }) {
    const check = guardAdminAction(chatId, perms, { requireBotAdmin: true });
    if (!check.ok) return check;
    if (!targets || targets.length === 0) {
      return { ok: false, error: 'Mentionne ou cite la personne à promouvoir.' };
    }
    await sock.groupParticipantsUpdate(chatId, targets, 'promote');
    return {
      ok: true,
      action: 'promote',
      mentions: targets,
      message: `Privilèges élevés. ${targets.map(formatMentionTag).join(', ')} fait désormais partie des administrateurs.`,
    };
  },

  async demoteMembers({ sock, chatId, perms, targets }) {
    const check = guardAdminAction(chatId, perms, { requireBotAdmin: true });
    if (!check.ok) return check;
    if (!targets || targets.length === 0) {
      return { ok: false, error: 'Mentionne ou cite la personne à rétrograder.' };
    }
    await sock.groupParticipantsUpdate(chatId, targets, 'demote');
    return {
      ok: true,
      action: 'demote',
      mentions: targets,
      message: `Privilèges révoqués pour ${targets.map(formatMentionTag).join(', ')}.`,
    };
  },

  async closeGroup({ sock, chatId, perms }) {
    const check = guardAdminAction(chatId, perms, { requireBotAdmin: true });
    if (!check.ok) return check;
    await sock.groupSettingUpdate(chatId, 'announcement');
    return {
      ok: true,
      action: 'close',
      message: 'Protocole de confinement activé. Seuls les administrateurs peuvent désormais écrire dans le groupe.',
    };
  },

  async openGroup({ sock, chatId, perms }) {
    const check = guardAdminAction(chatId, perms, { requireBotAdmin: true });
    if (!check.ok) return check;
    await sock.groupSettingUpdate(chatId, 'not_announcement');
    return {
      ok: true,
      action: 'open',
      message: 'Accès rétabli. Tous les membres peuvent de nouveau envoyer des messages.',
    };
  },

  async setGroupSubject({ sock, chatId, perms, subject }) {
    const check = guardAdminAction(chatId, perms, { requireBotAdmin: true });
    if (!check.ok) return check;
    const name = String(subject || '').trim().slice(0, 100);
    if (!name) {
      return { ok: false, error: 'Fournis le nouveau nom du groupe. Exemple : `!setname Atelier Krumkake`.' };
    }
    await sock.groupUpdateSubject(chatId, name);
    return {
      ok: true,
      action: 'setname',
      message: `Identité du groupe mise à jour : nouveau nom enregistré → *${name}*.`,
    };
  },

  async setGroupDescription({ sock, chatId, perms, description }) {
    const check = guardAdminAction(chatId, perms, { requireBotAdmin: true });
    if (!check.ok) return check;
    const desc = String(description || '').trim();
    if (!desc) {
      return { ok: false, error: 'Fournis la nouvelle description. Exemple : `!setdesc Bienvenue dans le groupe`.' };
    }
    await sock.groupUpdateDescription(chatId, desc);
    return {
      ok: true,
      action: 'setdesc',
      message: 'Journal du groupe mis à jour : la nouvelle description a été enregistrée.',
    };
  },

  async setGroupPicture({ sock, chatId, perms, imageBuffer }) {
    const check = guardAdminAction(chatId, perms, { requireBotAdmin: true });
    if (!check.ok) return check;
    if (!imageBuffer || imageBuffer.length === 0) {
      return { ok: false, error: 'Envoie une image avec `!setpp` ou réponds à une image avec `!setpp`.' };
    }
    await sock.updateProfilePicture(chatId, imageBuffer);
    return {
      ok: true,
      action: 'setpp',
      message: 'Identité visuelle mise à jour. La nouvelle photo de profil du groupe est en place.',
    };
  },

  async tagAll({ chatId, perms, participants, note = '', hidden = false }) {
    const check = guardAdminAction(chatId, perms, { requireBotAdmin: false });
    if (!check.ok) return check;
    const mentions = (participants || []).map((p) => normalizeJid(p.id)).filter(Boolean);
    if (mentions.length === 0) {
      return { ok: false, error: 'Aucun membre trouvé dans la liste du groupe.' };
    }

    if (hidden) {
      const text = note?.trim() || '📢 Annonce générale — veuillez consulter ce message.';
      return {
        ok: true,
        action: 'hidetag',
        mentions,
        message: text,
      };
    }

    const header = note?.trim()
      ? `📢 *Appel général d’Ineffa*\n${note.trim()}\n\n`
      : `📢 *Appel général d’Ineffa* (${mentions.length} membres)\n\n`;
    const list = mentions.map((j) => `• ${formatMentionTag(j)}`).join('\n');
    return {
      ok: true,
      action: 'tagall',
      mentions,
      message: `${header}${list}`,
    };
  },

  formatGroupInfo(groupMeta) {
    if (!groupMeta) return { ok: false, error: 'Métadonnées de groupe indisponibles.' };
    const participants = groupMeta.participants || [];
    const admins = participants.filter((p) => p.admin === 'admin' || p.admin === 'superadmin');
    const isClosed = groupMeta.announce ? 'Fermé (admins uniquement)' : 'Ouvert (tous les membres)';
    const lines = [
      `📋 *Diagnostic du groupe*`,
      `• *Nom* : ${groupMeta.subject || 'Inconnu'}`,
      `• *Membres* : ${participants.length}`,
      `• *Administrateurs* : ${admins.length}`,
      `• *Statut* : ${isClosed}`,
    ];
    if (groupMeta.desc) {
      lines.push(`• *Description* : ${groupMeta.desc.slice(0, 400)}`);
    }
    return { ok: true, message: lines.join('\n') };
  },
};
