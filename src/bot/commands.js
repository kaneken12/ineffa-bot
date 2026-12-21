import { downloadMediaMessage } from '@whiskeysockets/baileys';
import { computeDerivative, evaluateMath } from '../tools/math.js';
import { groupActions, resolveTargetJids } from '../tools/groupAdmin.js';
import { mediaToSticker } from '../tools/stickers.js';
import { buildDocumentAttachment } from '../tools/office.js';
import { formatDueDate, formatTaskList, normalizePriority, parseDueDate } from '../tools/tasks.js';
import { buildIneffaSystemPrompt } from '../persona/ineffa.js';
import { extractNumber } from '../utils/jid.js';

function formatUptime(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts = [];
  if (d) parts.push(`${d}j`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  parts.push(`${s % 60}s`);
  return parts.join(' ');
}

/**
 * Télécharge l'image/vidéo/sticker du message courant ou du message cité.
 */
async function downloadTargetMedia(baileysMsg, parsed, kind = 'any') {
  const m = parsed.media;
  let targetMsg = null;
  let meta = null;

  if ((kind === 'image' || kind === 'any') && m.hasImage) {
    targetMsg = baileysMsg;
    meta = { isAnimated: false, isWebp: false, ext: 'jpg' };
  } else if ((kind === 'sticker' || kind === 'any') && m.hasSticker) {
    targetMsg = baileysMsg;
    meta = { isAnimated: false, isWebp: true, ext: 'webp' };
  } else if (kind === 'any' && m.hasVideo) {
    targetMsg = baileysMsg;
    meta = { isAnimated: true, isWebp: false, ext: 'mp4' };
  } else if (parsed.quotedMessage) {
    const quotedKey = {
      remoteJid: baileysMsg.key.remoteJid,
      id: parsed.contextInfo.stanzaId,
      participant: parsed.contextInfo.participant,
    };
    const fakeQuoted = { key: quotedKey, message: parsed.quotedMessage };

    if ((kind === 'image' || kind === 'any') && m.quotedHasImage) {
      targetMsg = fakeQuoted;
      meta = { isAnimated: false, isWebp: false, ext: 'jpg' };
    } else if ((kind === 'sticker' || kind === 'any') && m.quotedHasSticker) {
      targetMsg = fakeQuoted;
      meta = { isAnimated: false, isWebp: true, ext: 'webp' };
    } else if (kind === 'any' && m.quotedHasVideo) {
      targetMsg = fakeQuoted;
      meta = { isAnimated: true, isWebp: false, ext: 'mp4' };
    }
  }

  if (!targetMsg) return null;
  const buffer = await downloadMediaMessage(targetMsg, 'buffer', {});
  return { buffer, ...meta };
}

/**
 * Exécute une commande explicite (!help, !calc, !sticker, !add, !kick, !tagall, etc.).
 * Retourne `true` si traitée.
 */
export async function handleCommand({
  sock,
  baileysMsg,
  chatId,
  senderId,
  senderName,
  parsed,
  perms,
  isGroup,
  config,
  memory,
  rotator,
  gemini,
  stickerLibrary,
  startedAt,
}) {
  const withoutPrefix = parsed.text.slice(config.prefix.length).trim();
  const [rawCmd, ...args] = withoutPrefix.split(/\s+/);
  const cmd = (rawCmd || '').toLowerCase();
  const argText = args.join(' ').trim();
  const p = config.prefix;

  const reply = (text, mentions = []) =>
    sock.sendMessage(
      chatId,
      { text, ...(mentions.length ? { mentions } : {}) },
      { quoted: baileysMsg }
    );

  switch (cmd) {
    case 'help':
    case 'menu':
    case 'aide': {
      await reply(
        [
          `⚡ *${config.botName} — Manuel opérationnel*`,
          `_Automate polyvalente • Atelier Clink-Clank Krumkake_`,
          ``,
          `💬 *Conversation & Esprit critique*`,
          `• Mentionne-moi (*@${config.botName}*), réponds à mes messages ou écris mon nom.`,
          `• Je m’adapte à votre langue et vos codes sociaux tout en gardant ma logique comparative.`,
          ``,
          `🗂️ *Tâches & Rappels persistants*`,
          `• \`${p}task <titre> [| échéance] [| priorité]\` — Mémoriser une tâche`,
          `• \`${p}remind <délai/date> | <message>\` — Rappel programmé (ex: \`dans 2h | Réunion\`)`,
          `• \`${p}tasks [all|done|mine]\` — Rappel des tâches mémorisées`,
          `• \`${p}done <id>\` / \`${p}deltask <id>\` — Valider / supprimer`,
          `• \`${p}cleartasks\` — Nettoyer les tâches terminées`,
          ``,
          `💼 *Bureautique*`,
          `• \`${p}office\` / \`${p}bureautique\` — Guide bureautique complet`,
          `• \`${p}mail <sujet/contexte>\` — Rédiger un e-mail professionnel`,
          `• \`${p}cr <notes>\` — Compte-rendu de réunion structuré`,
          `• \`${p}resume\` — Résumer un message/texte cité`,
          `• \`${p}corriger <texte>\` — Corriger orthographe & style`,
          `• \`${p}traduire <langue> <texte>\` — Traduire avec précision`,
          `• \`${p}doc <csv|md|txt> <nom> | <contenu>\` — Exporter un fichier`,
          ``,
          `🧮 *Mathématiques*`,
          `• \`${p}calc <expression>\` — Calcul exact (ex: \`${p}calc 15% de 84500\`)`,
          `• \`${p}deriv <expr>\` — Dérivée symbolique`,
          ``,
          `🎨 *Stickers*`,
          `• \`${p}sticker\` (ou \`${p}s\`) — Convertit une image/GIF/vidéo en sticker`,
          `• \`${p}savesticker <humeur>\` / \`${p}stickers\``,
          ``,
          `🧠 *Mémoire & Apprentissage*`,
          `• \`${p}memory\` — Archives apprises (langues, normes, notes critiques)`,
          `• \`${p}learn <terme> = <sens>\` — M’enseigne un mot/argot/règle`,
          `• \`${p}forget\` — Réinitialise l’historique récent (admin)`,
          ``,
          `🛡️ *Gestion de groupe (Admins)*`,
          `• \`${p}add <numéro>\` — Ajouter un membre`,
          `• \`${p}kick @membre\` — Retirer un membre`,
          `• \`${p}promote @membre\` / \`${p}demote @membre\``,
          `• \`${p}tagall [msg]\` / \`${p}hidetag [msg]\` — Mentionner tout le monde`,
          `• \`${p}close\` / \`${p}open\` — Fermer / ouvrir le groupe`,
          `• \`${p}setname <nom>\` — Modifier le nom du groupe`,
          `• \`${p}setdesc <texte>\` — Modifier la description`,
          `• \`${p}setpp\` — Modifier la photo de profil du groupe`,
          `• \`${p}groupinfo\` — Diagnostic du groupe`,
          ``,
          `⚙️ *Système*`,
          `• \`${p}status\` / \`${p}keys\` — État & rotation des 5 clés Gemini`,
        ].join('\n')
      );
      return true;
    }

    case 'office':
    case 'bureautique': {
      await reply(
        [
          `💼 *Module bureautique — ${config.botName}*`,
          `Je peux vous assister par commande ou simplement en me mentionnant :`,
          `• *Rédaction* : \`${p}mail <contexte>\`, lettres, notes de service, devis simples`,
          `• *Réunions* : \`${p}cr <notes brutes>\` → compte-rendu structuré`,
          `• *Synthèse* : \`${p}resume\` en répondant à un message long (ou en joignant un \`.txt\`/\`.csv\`/\`.md\`/\`.pdf\`)`,
          `• *Relecture* : \`${p}corriger <texte>\` et \`${p}traduire <langue> <texte>\``,
          `• *Fichiers exportables* : \`${p}doc csv budget | Poste;Montant\\nLoyer;500\` (Excel FR avec accents UTF-8 !)`,
          `• *Tableaux & Formules* : mentionne-moi pour obtenir des formules Excel/Sheets ou analyser un CSV joint.`,
        ].join('\n')
      );
      return true;
    }

    case 'status':
    case 'keys':
    case 'ping': {
      const stats = memory.getStats();
      const slots = rotator.getStatus();
      const lines = [
        `📡 *Diagnostic système — ${config.botName}*`,
        `• *Disponibilité* : ${formatUptime(Date.now() - startedAt)}`,
        `• *Modèle* : \`${config.geminiModel}\``,
        `• *Fuseau horaire* : \`${config.timezone}\``,
        `• *Mémoire* : ${stats.messages} msgs | ${stats.chats} chats | ${stats.profiles} profils | ${stats.glossary} termes | ${stats.tasksPending} tâches actives | ${stats.stickers} stickers`,
        ``,
        `🔑 *Rotation Gemini (${slots.length} clé(s))*`,
        ...slots.map((s) => {
          const icon = s.status === 'ready' || s.status === 'ok' ? '🟢' : s.status === 'rate_limited' ? '🟡' : '🔴';
          const cd = s.cooldownRemainingSec > 0 ? ` (cooldown ${s.cooldownRemainingSec}s)` : '';
          return `${icon} Clé #${s.index} (\`${s.masked}\`) — ${s.successes}/${s.requests} ok, ${s.rateLimits}×429${cd}`;
        }),
      ];
      await reply(lines.join('\n'));
      return true;
    }

    // ---- Commandes Tâches & Rappels ----
    case 'task':
    case 'tache':
    case 'todo':
    case 'addtask': {
      if (!argText) {
        await reply(
          `Utilisation : \`${p}task <titre> [| échéance] [| priorité] [| catégorie]\`\n` +
            `Exemples :\n• \`${p}task Envoyer le rapport mensuel | demain 9h | haute | bureau\`\n• \`${p}task Réviser le chapitre 4\``
        );
        return true;
      }
      const segments = argText.split('|').map((s) => s.trim()).filter(Boolean);
      const title = segments[0];
      let dueAt = null;
      let priority = 'normale';
      let category = 'general';
      let notes = '';

      if (segments[1]) {
        const parsedDue = parseDueDate(segments[1]);
        if (parsedDue) {
          dueAt = parsedDue;
        } else if (['basse', 'normale', 'haute', 'urgente', 'low', 'high', 'urgent'].includes(segments[1].toLowerCase())) {
          priority = normalizePriority(segments[1]);
        } else {
          notes = segments[1];
        }
      }
      if (segments[2]) {
        if (['basse', 'normale', 'haute', 'urgente', 'low', 'high', 'urgent', 'normal', 'importante'].includes(segments[2].toLowerCase())) {
          priority = normalizePriority(segments[2]);
        } else if (!category || category === 'general') {
          category = segments[2];
        }
      }
      if (segments[3]) {
        category = segments[3];
      }

      const task = memory.createTask({
        chatId,
        ownerId: senderId,
        ownerName: senderName,
        title,
        notes,
        priority,
        category,
        dueAt,
      });
      const dueStr = task.due_at ? `\n• *Échéance* : ${formatDueDate(task.due_at, config.timezone)} _(rappel programmé)_` : '';
      await reply(
        `✅ *Tâche mémorisée (#${task.id})*\n• *Intitulé* : ${task.title}\n• *Priorité* : ${task.priority}${dueStr}`
      );
      return true;
    }

    case 'remind':
    case 'rappelle': {
      if (!argText.includes('|')) {
        await reply(
          `Utilisation : \`${p}remind <délai ou date> | <message>\`\n` +
            `Exemples :\n• \`${p}remind dans 30 min | Vérifier les mails\`\n• \`${p}remind demain 9h | Appeler le fournisseur\``
        );
        return true;
      }
      const [rawWhen, ...msgParts] = argText.split('|');
      const dueAt = parseDueDate(rawWhen.trim());
      const title = msgParts.join('|').trim();
      if (!dueAt || !title) {
        await reply(
          `Date/délai non reconnu ou message vide. Essayez par exemple \`dans 2h\`, \`demain 14h30\`, ou \`25/12/2026 09h\`.`
        );
        return true;
      }
      const task = memory.createTask({
        chatId,
        ownerId: senderId,
        ownerName: senderName,
        title,
        priority: 'haute',
        category: 'rappel',
        dueAt,
      });
      await reply(
        `⏰ *Rappel programmé (#${task.id})*\n• *Message* : ${task.title}\n• *Déclenchement* : ${formatDueDate(task.due_at, config.timezone)}`
      );
      return true;
    }

    case 'tasks':
    case 'taches':
    case 'todos':
    case 'rappel':
    case 'rappels': {
      const flag = (args[0] || '').toLowerCase();
      let status = 'pending';
      let ownerId = null;
      let title = 'Tâches mémorisées';

      if (flag === 'all' || flag === 'toutes' || flag === 'tout') {
        status = 'all';
        title = 'Toutes les tâches mémorisées';
      } else if (flag === 'done' || flag === 'faites' || flag === 'terminees') {
        status = 'done';
        title = 'Tâches terminées';
      } else if (flag === 'mine' || flag === 'moi' || flag === 'mes') {
        ownerId = senderId;
        title = `Tâches de ${senderName}`;
      }

      let tasks = memory.listTasks(chatId, { status, ownerId, limit: 30 });
      if (flag === 'urgent' || flag === 'urgentes') {
        tasks = tasks.filter((t) => t.priority === 'urgente' || t.priority === 'haute');
        title = 'Tâches prioritaires / urgentes';
      }
      await reply(formatTaskList(tasks, { timezone: config.timezone, title, showOwner: isGroup && !ownerId }));
      return true;
    }

    case 'done':
    case 'fait':
    case 'terminer': {
      if (!argText) {
        await reply(`Utilisation : \`${p}done <id ou mot-clé>\``);
        return true;
      }
      const id = Number.parseInt(argText, 10);
      const updated = Number.isInteger(id) && String(id) === argText
        ? memory.updateTaskStatus(chatId, id, 'done')
        : memory.completeTaskByTitle(chatId, argText);
      if (!updated) {
        await reply(`⚠️ Tâche introuvable ou déjà clôturée. Consultez \`${p}tasks\`.`);
      } else {
        await reply(`✅ Tâche *#${updated.id}* marquée comme terminée : _${updated.title}_. Journaux mis à jour.`);
      }
      return true;
    }

    case 'deltask':
    case 'suptache': {
      const id = Number.parseInt(args[0], 10);
      if (!Number.isInteger(id)) {
        await reply(`Utilisation : \`${p}deltask <id>\``);
        return true;
      }
      const ok = memory.deleteTask(chatId, id);
      await reply(ok ? `🗑️ Tâche *#${id}* supprimée.` : `⚠️ Aucune tâche *#${id}* trouvée ici.`);
      return true;
    }

    case 'cleartasks': {
      const count = memory.clearDoneTasks(chatId);
      await reply(`🧹 Archivage effectué : ${count} tâche(s) terminée(s) supprimée(s).`);
      return true;
    }

    // ---- Commandes Bureautique rapides ----
    case 'doc': {
      if (!argText.includes('|')) {
        await reply(
          `Utilisation : \`${p}doc <csv|md|txt> <nom_fichier> | <contenu>\`\n` +
            `Astuce : pour un tableau plus complexe, mentionne-moi simplement en décrivant ce que tu veux !`
        );
        return true;
      }
      const [headerPart, ...contentParts] = argText.split('|');
      const headerTokens = headerPart.trim().split(/\s+/);
      const format = (headerTokens[0] || 'txt').toLowerCase();
      const rawName = headerTokens.slice(1).join('_') || 'document_ineffa';
      const content = contentParts.join('|').replace(/\\n/g, '\n').trim();
      if (!content) {
        await reply('Le contenu du document ne peut pas être vide.');
        return true;
      }
      const doc = buildDocumentAttachment({ fileName: rawName, format, content });
      await sock.sendMessage(
        chatId,
        {
          document: doc.buffer,
          fileName: doc.fileName,
          mimetype: doc.mimetype,
          caption: `📄 Document généré par ${config.botName} : *${doc.fileName}*`,
        },
        { quoted: baileysMsg }
      );
      return true;
    }

    case 'mail':
    case 'cr':
    case 'resume':
    case 'resumer':
    case 'corriger':
    case 'traduire': {
      if (!gemini) return false;
      const sourceText = argText || parsed.quotedText;
      if (!sourceText) {
        await reply(`Fournis un texte ou réponds à un message avec \`${p}${cmd}\`.`);
        return true;
      }

      const taskInstructions = {
        mail: `Rédige un e-mail professionnel clair, structuré (Objet, formule d'appel, corps concis, formule de politesse) basé sur : ${sourceText}`,
        cr: `Transforme ces notes brutes en un compte-rendu de réunion structuré (Contexte, Points abordés, Décisions prises, Plan d'actions avec responsables/échéances) :\n${sourceText}`,
        resume: `Fais un résumé clair et structuré (points clés essentiels + actions éventuelles) de ce texte :\n${sourceText}`,
        resumer: `Fais un résumé clair et structuré (points clés essentiels + actions éventuelles) de ce texte :\n${sourceText}`,
        corriger: `Corrige l'orthographe, la grammaire et la fluidité de ce texte sans en altérer le sens. Donne d'abord la version corrigée, puis brièvement les corrections majeures :\n${sourceText}`,
        traduire: `Traduis fidèlement ce texte dans la langue demandée (si non précisée, vers le français ou l'anglais selon la langue source) :\n${sourceText}`,
      };

      await sock.sendPresenceUpdate('composing', chatId).catch(() => {});
      const sys = buildIneffaSystemPrompt({
        botName: config.botName,
        chatType: isGroup ? 'group' : 'dm',
        senderName,
        senderIsAdmin: perms.senderIsAdmin,
        botIsAdmin: perms.botIsAdmin,
        autoStickers: false,
        timezone: config.timezone,
      });
      const { text } = await gemini.generateWithTools({
        systemInstruction: sys,
        contents: [{ role: 'user', parts: [{ text: taskInstructions[cmd] }] }],
        tools: [],
        maxOutputTokens: 1400,
        temperature: 0.4,
      });
      await reply(text || 'Analyse terminée, mais aucun texte n’a été produit.');
      return true;
    }

    case 'calc':
    case 'math': {
      if (!argText) {
        await reply(`Utilisation : \`${p}calc <expression>\`\nExemples : \`${p}calc 15% de 84500\`, \`${p}calc sqrt(225) + 4^3\``);
        return true;
      }
      const res = evaluateMath(argText);
      if (!res.ok) {
        await reply(`⚠️ Module de calcul : ${res.error}`);
      } else {
        await reply(`🧮 *Calcul vérifié*\n• Expression : \`${res.expression}\`\n• Résultat : *${res.result}*`);
      }
      return true;
    }

    case 'deriv':
    case 'derivee': {
      if (!argText) {
        await reply(`Utilisation : \`${p}deriv <expression>\` (ex: \`${p}deriv x^3 + 2*x\`)`);
        return true;
      }
      const res = computeDerivative(argText, 'x');
      if (!res.ok) {
        await reply(`⚠️ ${res.error}`);
      } else {
        await reply(`📐 *Dérivée calculée*\n• f(x) = \`${res.expression}\`\n• f'(x) = *${res.derivative}*`);
      }
      return true;
    }

    case 'sticker':
    case 's': {
      const target = await downloadTargetMedia(baileysMsg, parsed, 'any');
      if (!target) {
        await reply(`Envoie ou réponds à une image, un GIF ou une courte vidéo avec \`${p}sticker\`.`);
        return true;
      }
      try {
        const crop = args.includes('crop') || args.includes('c');
        const webpBuf = target.isWebp
          ? target.buffer
          : await mediaToSticker(target.buffer, {
              isAnimated: target.isAnimated,
              inputExt: target.ext,
              packName: config.stickerPack,
              authorName: config.stickerAuthor,
              tmpDir: `${config.dataDir}/tmp`,
              cropSquare: crop,
            });
        await sock.sendMessage(chatId, { sticker: webpBuf }, { quoted: baileysMsg });
      } catch (err) {
        await reply(`⚠️ Conversion en sticker impossible : ${err.message}`);
      }
      return true;
    }

    case 'savesticker': {
      const mood = (args[0] || 'default').toLowerCase();
      const target = await downloadTargetMedia(baileysMsg, parsed, 'any');
      if (!target) {
        await reply(`Réponds à un sticker ou une image avec \`${p}savesticker <humeur>\` (ex: happy, laugh, thinking, angry, ok, shy).`);
        return true;
      }
      try {
        const saved = await stickerLibrary.saveSticker(target.buffer, {
          mood,
          isWebp: target.isWebp,
          isAnimated: target.isAnimated,
          inputExt: target.ext,
          addedBy: senderId,
        });
        await reply(`✅ Sticker archivé dans la catégorie *${saved.mood}* (${Math.round(saved.size / 1024)} Ko).`);
      } catch (err) {
        await reply(`⚠️ Impossible de sauvegarder le sticker : ${err.message}`);
      }
      return true;
    }

    case 'stickers': {
      const counts = stickerLibrary.getMoodSummary();
      if (counts.length === 0) {
        await reply(`Ma bibliothèque de stickers est encore vide. Réponds à un sticker avec \`${p}savesticker <humeur>\` pour m'en apprendre !`);
      } else {
        await reply(`🎨 *Bibliothèque de stickers*\n${counts.map((c) => `• *${c.mood}* : ${c.count}`).join('\n')}`);
      }
      return true;
    }

    case 'memory':
    case 'memoire': {
      const gCtx = memory.getGroupContext(chatId);
      const gloss = memory.getGlossary(chatId, 10);
      const profiles = memory.getUserProfiles(chatId, 6);
      const summary = memory.getChatSummaryRow(chatId)?.summary || '';

      const lines = [`🧠 *Archives mémoire — ${isGroup ? 'ce groupe' : 'ce DM'}*`];
      if (gCtx?.dominant_lang) lines.push(`• *Langues/registre* : ${gCtx.dominant_lang}`);
      if (gCtx?.summary) lines.push(`• *Ambiance* : ${gCtx.summary}`);
      if (gCtx?.social_norms) lines.push(`• *Codes sociaux* : ${gCtx.social_norms}`);
      if (gCtx?.culture) lines.push(`• *Culture/blagues* : ${gCtx.culture}`);
      if (gCtx?.critical_notes) lines.push(`• *Repères critiques* : ${gCtx.critical_notes}`);
      if (summary) lines.push(`\n📝 *Résumé long-terme* :\n${summary}`);
      if (profiles.length) {
        lines.push(`\n👥 *Membres mémorisés* :`);
        for (const u of profiles) {
          lines.push(`• *${u.display_name || extractNumber(u.user_id)}* : ${u.facts || u.preferred_lang || 'connu'}`);
        }
      }
      if (gloss.length) {
        lines.push(`\n📖 *Lexique appris* :`);
        for (const g of gloss) {
          lines.push(`• *${g.term}*${g.language ? ` [${g.language}]` : ''} : ${g.meaning}`);
        }
      }
      if (lines.length === 1) {
        lines.push(`Mes journaux sont encore vierges pour cette discussion. Continuez à discuter ou utilisez \`${p}learn terme = sens\`.`);
      }
      await reply(lines.join('\n'));
      return true;
    }

    case 'learn':
    case 'apprends': {
      if (!argText.includes('=')) {
        await reply(`Utilisation : \`${p}learn <terme> = <signification>\`\nExemple : \`${p}learn krumkake = pâtisserie norvégienne croquante\``);
        return true;
      }
      const [rawTerm, ...rest] = argText.split('=');
      const term = rawTerm.trim();
      const meaning = rest.join('=').trim();
      if (!term || !meaning) {
        await reply('Précise à la fois le terme et sa signification.');
        return true;
      }
      memory.upsertGlossaryTerm(chatId, { term, meaning });
      await reply(`📘 Journal linguistique mis à jour : *${term}* → ${meaning}`);
      return true;
    }

    case 'forget':
    case 'oublie': {
      if (isGroup && !perms.senderIsAdmin) {
        await reply('Seuls les administrateurs peuvent effacer l’historique de ce groupe.');
        return true;
      }
      memory.clearChatMessages(chatId);
      await reply('🧹 Mémoire conversationnelle récente réinitialisée. Mon lexique et vos profils restent intacts.');
      return true;
    }

    // ---- Commandes de gestion de groupe ----
    case 'add': {
      const targets = resolveTargetJids({ rawArgs: args });
      const res = await groupActions.addMembers({ sock, chatId, perms, targets });
      await reply(res.ok ? res.message : `⚠️ ${res.error}`, res.mentions || []);
      return true;
    }

    case 'kick':
    case 'remove': {
      const targets = resolveTargetJids({
        mentionedJids: parsed.mentionedJids,
        rawArgs: args,
        quotedSender: parsed.quotedParticipant,
      });
      const res = await groupActions.removeMembers({ sock, chatId, perms, targets, botUser: sock.user });
      await reply(res.ok ? res.message : `⚠️ ${res.error}`, res.mentions || []);
      return true;
    }

    case 'promote': {
      const targets = resolveTargetJids({
        mentionedJids: parsed.mentionedJids,
        rawArgs: args,
        quotedSender: parsed.quotedParticipant,
      });
      const res = await groupActions.promoteMembers({ sock, chatId, perms, targets });
      await reply(res.ok ? res.message : `⚠️ ${res.error}`, res.mentions || []);
      return true;
    }

    case 'demote': {
      const targets = resolveTargetJids({
        mentionedJids: parsed.mentionedJids,
        rawArgs: args,
        quotedSender: parsed.quotedParticipant,
      });
      const res = await groupActions.demoteMembers({ sock, chatId, perms, targets });
      await reply(res.ok ? res.message : `⚠️ ${res.error}`, res.mentions || []);
      return true;
    }

    case 'close':
    case 'fermer': {
      const res = await groupActions.closeGroup({ sock, chatId, perms });
      await reply(res.ok ? res.message : `⚠️ ${res.error}`);
      return true;
    }

    case 'open':
    case 'ouvrir': {
      const res = await groupActions.openGroup({ sock, chatId, perms });
      await reply(res.ok ? res.message : `⚠️ ${res.error}`);
      return true;
    }

    case 'setname':
    case 'subject':
    case 'nom': {
      const res = await groupActions.setGroupSubject({ sock, chatId, perms, subject: argText });
      await reply(res.ok ? res.message : `⚠️ ${res.error}`);
      return true;
    }

    case 'setdesc':
    case 'desc': {
      const res = await groupActions.setGroupDescription({ sock, chatId, perms, description: argText });
      await reply(res.ok ? res.message : `⚠️ ${res.error}`);
      return true;
    }

    case 'setpp':
    case 'pp': {
      const img = await downloadTargetMedia(baileysMsg, parsed, 'image');
      const res = await groupActions.setGroupPicture({ sock, chatId, perms, imageBuffer: img?.buffer });
      await reply(res.ok ? res.message : `⚠️ ${res.error}`);
      return true;
    }

    case 'tagall':
    case 'everyone': {
      const res = await groupActions.tagAll({
        chatId,
        perms,
        participants: perms.participants,
        note: argText,
        hidden: false,
      });
      await reply(res.ok ? res.message : `⚠️ ${res.error}`, res.mentions || []);
      return true;
    }

    case 'hidetag':
    case 'tag': {
      const res = await groupActions.tagAll({
        chatId,
        perms,
        participants: perms.participants,
        note: argText,
        hidden: true,
      });
      await reply(res.ok ? res.message : `⚠️ ${res.error}`, res.mentions || []);
      return true;
    }

    case 'groupinfo':
    case 'info': {
      if (!isGroup) {
        await reply('Cette commande s’utilise uniquement dans un groupe.');
        return true;
      }
      const meta = await sock.groupMetadata(chatId);
      const res = groupActions.formatGroupInfo(meta);
      await reply(res.ok ? res.message : `⚠️ ${res.error}`);
      return true;
    }

    default:
      // Commande inconnue : ne pas spammer les groupes si un autre bot utilise !
      return false;
  }
}
