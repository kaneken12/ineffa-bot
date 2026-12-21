import { downloadMediaMessage } from '@whiskeysockets/baileys';
import { buildIneffaSystemPrompt } from '../persona/ineffa.js';
import { evaluateGroupPermissions } from '../tools/groupAdmin.js';
import { buildToolDeclarations, createToolHandler } from '../tools/declarations.js';
import { classifyIncomingDocument, extractUtf8Text } from '../tools/office.js';
import { evaluateTrigger, parseIncomingMessage, stripBotMention } from './triggers.js';
import { handleCommand } from './commands.js';
import { getBotIdentifiers, getSenderJid, isGroupJid } from '../utils/jid.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('handler');

/**
 * Construit le tableau `contents` au format Gemini en fusionnant les tours consécutifs
 * du même rôle (exigence API Gemini : alternance user/model propre).
 */
export function buildGeminiContents(recentMessages, currentUserText, currentImagePart = null) {
  const contents = [];

  const pushTurn = (role, parts) => {
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts.push(...parts);
    } else {
      contents.push({ role, parts });
    }
  };

  for (const m of recentMessages) {
    if (m.role === 'model') {
      pushTurn('model', [{ text: m.content }]);
    } else {
      pushTurn('user', [{ text: `[${m.sender_name}] ${m.content}` }]);
    }
  }

  const currentParts = [];
  if (currentUserText) {
    currentParts.push({ text: currentUserText });
  }
  if (currentImagePart) {
    currentParts.push(currentImagePart);
  }
  if (currentParts.length > 0) {
    pushTurn('user', currentParts);
  }

  // Gemini attend idéalement que la conversation commence par un message user
  while (contents.length > 0 && contents[0].role !== 'user') {
    contents.shift();
  }

  return contents;
}

/**
 * Crée le gestionnaire principal des messages entrants WhatsApp.
 */
export function createMessageHandler({ config, memory, rotator, gemini, learner, stickerLibrary, startedAt }) {
  // File d'attente légère par chat pour éviter les collisions d'ordre sur un même groupe
  const chatLocks = new Map();

  const withChatLock = (chatId, task) => {
    const prev = chatLocks.get(chatId) || Promise.resolve();
    const next = prev.then(task, task).finally(() => {
      if (chatLocks.get(chatId) === next) chatLocks.delete(chatId);
    });
    chatLocks.set(chatId, next);
    return next;
  };

  return async function onMessage(sock, baileysMsg) {
    try {
      if (!baileysMsg?.message || baileysMsg.key?.fromMe) return;
      const chatId = baileysMsg.key?.remoteJid;
      if (!chatId || chatId === 'status@broadcast') return;

      const parsed = parseIncomingMessage(baileysMsg);
      if (!parsed) return;

      const botIds = getBotIdentifiers(sock.user);
      const senderId = getSenderJid(baileysMsg);
      const senderName = (baileysMsg.pushName || 'Membre').trim().slice(0, 60);
      const isGroup = isGroupJid(chatId);

      const trigger = evaluateTrigger({
        remoteJid: chatId,
        parsed,
        botIds,
        prefix: config.prefix,
        triggerNames: config.triggerNames,
        allowDm: config.allowDm,
      });

      // Ignore les messages vides (stickers sans texte ni commande, etc.) sauf si déclenché
      if (!parsed.text && !parsed.media.hasImage && !parsed.media.hasDocument && !trigger.shouldRespond) return;

      // Écoute passive pour la mémoire contextuelle & l'apprentissage de nouveaux langages
      if (!trigger.shouldRespond) {
        if (isGroup && config.passiveListen && parsed.text) {
          memory.saveMessage({
            chatId,
            senderId,
            senderName,
            role: 'user',
            content: parsed.text,
          });
          learner.maybeSchedule(chatId);
        }
        return;
      }

      await withChatLock(chatId, async () => {
        // Récupère les métadonnées/permissions du groupe si nécessaire
        let groupMeta = null;
        let perms = {
          isOwner: config.ownerNumbers.includes(senderId.split('@')[0]),
          senderIsAdmin: config.ownerNumbers.includes(senderId.split('@')[0]),
          botIsAdmin: false,
          participants: [],
        };

        if (isGroup) {
          try {
            groupMeta = await sock.groupMetadata(chatId);
            perms = evaluateGroupPermissions(groupMeta, senderId, sock.user, config.ownerNumbers);
          } catch (err) {
            log.warn(`Impossible de lire les métadonnées du groupe ${chatId}: ${err.message}`);
          }
        }

        // 1) Commande explicite (!help, !calc, !sticker, !add, !kick, !tagall...)
        if (trigger.isCommand) {
          const handled = await handleCommand({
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
          });
          if (handled) return;
        }

        // 2) Réponse conversationnelle via Gemini (Ineffa)
        await sock.sendPresenceUpdate('composing', chatId).catch(() => {});

        const cleanText = stripBotMention(parsed.text, botIds);
        const quotePrefix = parsed.quotedText
          ? `(En réponse à : "${parsed.quotedText.slice(0, 220)}") `
          : '';

        // Charge l'historique AVANT d'ajouter le message courant (évite doublon)
        const recentMessages = memory.getRecentMessages(chatId, config.contextMessageLimit);

        // Support multimodal image (et réutilisation possible pour !setpp naturel)
        let currentMediaPart = null;
        let profileImageBuffer = null;
        if (parsed.media.hasImage || (parsed.media.quotedHasImage && !cleanText.startsWith(config.prefix))) {
          try {
            const imgMsg = parsed.media.hasImage
              ? baileysMsg
              : {
                  key: {
                    remoteJid: chatId,
                    id: parsed.contextInfo.stanzaId,
                    participant: parsed.contextInfo.participant,
                  },
                  message: parsed.quotedMessage,
                };
            const imgBuffer = await downloadMediaMessage(imgMsg, 'buffer', {});
            profileImageBuffer = imgBuffer;
            const mime =
              (parsed.media.hasImage
                ? parsed.rawContent.imageMessage?.mimetype
                : parsed.quotedMessage?.imageMessage?.mimetype) || 'image/jpeg';
            currentMediaPart = {
              inlineData: {
                mimeType: mime,
                data: imgBuffer.toString('base64'),
              },
            };
          } catch (err) {
            log.debug(`Téléchargement image ignoré: ${err.message}`);
          }
        }

        // Support bureautique : lecture de documents texte (.txt, .csv, .md, .json) et PDF multimodal
        let docContextNote = '';
        if (!currentMediaPart && (parsed.media.hasDocument || parsed.media.quotedHasDocument)) {
          try {
            const docMsgObj = parsed.media.hasDocument
              ? parsed.rawContent.documentMessage
              : parsed.quotedMessage?.documentMessage;
            const docInfo = classifyIncomingDocument(docMsgObj);
            if (docInfo.kind === 'text' || docInfo.kind === 'pdf') {
              const dlMsg = parsed.media.hasDocument
                ? baileysMsg
                : {
                    key: {
                      remoteJid: chatId,
                      id: parsed.contextInfo.stanzaId,
                      participant: parsed.contextInfo.participant,
                    },
                    message: parsed.quotedMessage,
                  };
              const docBuffer = await downloadMediaMessage(dlMsg, 'buffer', {});
              if (docInfo.kind === 'text') {
                const { text: docText, truncated } = extractUtf8Text(docBuffer, config.maxDocTextBytes);
                docContextNote =
                  `\n\n[Document joint: ${docInfo.fileName}${truncated ? ' (tronqué)' : ''}]\n${docText}`;
              } else if (docInfo.kind === 'pdf') {
                if (docBuffer.length <= config.maxPdfBytes) {
                  currentMediaPart = {
                    inlineData: {
                      mimeType: 'application/pdf',
                      data: docBuffer.toString('base64'),
                    },
                  };
                  docContextNote = `\n\n[PDF joint: ${docInfo.fileName}]`;
                } else {
                  docContextNote = `\n\n[PDF joint "${docInfo.fileName}" trop volumineux (> ${Math.round(config.maxPdfBytes / 1024 / 1024)} Mo)]`;
                }
              }
            } else if (docMsgObj?.fileName) {
              docContextNote = `\n\n[Document non pris en charge nativement: ${docMsgObj.fileName} (${docInfo.mime || 'format inconnu'})]`;
            }
          } catch (err) {
            log.debug(`Téléchargement document ignoré: ${err.message}`);
          }
        }

        const userPrompt = `${quotePrefix}[${senderName}] ${cleanText || '(t’a mentionnée)'}${docContextNote}`.trim();

        // Enregistre le message entrant dans SQLite
        if (cleanText || parsed.media.hasImage || parsed.media.hasDocument) {
          memory.saveMessage({
            chatId,
            senderId,
            senderName,
            role: 'user',
            content: cleanText || (parsed.media.hasDocument ? '[Document envoyé]' : '[Image envoyée]'),
          });
        }

        // Construit le prompt système fidèle à Ineffa + mémoire adaptative + tâches actives
        const stickerMoods = stickerLibrary.getAvailableMoods();
        const pendingTasks = memory.listTasks(chatId, { status: 'pending', limit: 10 });
        const systemInstruction = buildIneffaSystemPrompt({
          botName: config.botName,
          chatType: isGroup ? 'group' : 'dm',
          groupMeta: groupMeta
            ? { subject: groupMeta.subject, size: groupMeta.participants?.length, desc: groupMeta.desc }
            : null,
          senderName,
          senderIsAdmin: perms.senderIsAdmin,
          botIsAdmin: perms.botIsAdmin,
          chatSummary: memory.getChatSummaryRow(chatId)?.summary || '',
          groupContext: memory.getGroupContext(chatId),
          userProfiles: memory.getUserProfiles(chatId, 10),
          glossary: memory.getGlossary(chatId, 25),
          pendingTasks,
          stickerMoods,
          autoStickers: config.autoStickers,
          timezone: config.timezone,
        });

        const tools = buildToolDeclarations({
          isGroup,
          hasStickers: config.autoStickers && stickerMoods.length > 0,
          hasImageForProfile: isGroup && Boolean(profileImageBuffer),
        });

        const toolHandler = createToolHandler({
          sock,
          chatId,
          senderId,
          senderName,
          mentionedJids: parsed.mentionedJids,
          quotedSender: parsed.quotedParticipant,
          perms,
          groupMeta,
          botUser: sock.user,
          memory,
          stickerLibrary,
          profileImageBuffer,
          timezone: config.timezone,
        });

        const contents = buildGeminiContents(recentMessages, userPrompt, currentMediaPart);

        const { text, sideEffects } = await gemini.generateWithTools({
          systemInstruction,
          contents,
          tools,
          toolHandler,
          maxOutputTokens: 1400,
        });

        // Exécute les effets directs (tagall / mentions / documents générés)
        const mentionsToAttach = [];
        const stickersToSend = [];
        const docsToSend = [];
        for (const fx of sideEffects) {
          if (fx.type === 'direct_message') {
            await sock.sendMessage(chatId, { text: fx.text, mentions: fx.mentions || [] }, { quoted: baileysMsg });
          } else if (fx.type === 'mentions' && Array.isArray(fx.jids)) {
            mentionsToAttach.push(...fx.jids);
          } else if (fx.type === 'sticker' && fx.buffer) {
            stickersToSend.push(fx.buffer);
          } else if (fx.type === 'document' && fx.document) {
            docsToSend.push(fx);
          }
        }

        if (text) {
          await sock.sendMessage(
            chatId,
            {
              text,
              ...(mentionsToAttach.length ? { mentions: [...new Set(mentionsToAttach)] } : {}),
            },
            { quoted: baileysMsg }
          );
          memory.saveMessage({
            chatId,
            senderId: 'ineffa-bot',
            senderName: config.botName,
            role: 'model',
            content: text,
          });
        }

        // Envoie éventuels fichiers bureautiques générés par Ineffa
        for (const docFx of docsToSend.slice(0, 2)) {
          await sock.sendMessage(
            chatId,
            {
              document: docFx.document.buffer,
              fileName: docFx.document.fileName,
              mimetype: docFx.document.mimetype,
              caption: docFx.caption || '',
            },
            { quoted: baileysMsg }
          );
        }

        // Envoie éventuel sticker de réaction décidé par Ineffa
        for (const sBuf of stickersToSend.slice(0, 1)) {
          await sock.sendMessage(chatId, { sticker: sBuf });
        }

        // Programme le cycle d'apprentissage / compression en arrière-plan
        learner.maybeSchedule(chatId);
      });
    } catch (err) {
      log.error(`Erreur traitement message: ${err.message}`);
      try {
        const chatId = baileysMsg?.key?.remoteJid;
        if (chatId && err.code === 'ALL_KEYS_EXHAUSTED') {
          await sock.sendMessage(
            chatId,
            {
              text: `⚡ Mes ${rotator.size} clés de relais sont temporairement en surcharge. Nouvelle tentative disponible dans environ *${err.retryAfterSec}s*.`,
            },
            { quoted: baileysMsg }
          );
        }
      } catch {
        // silence
      }
    }
  };
}
