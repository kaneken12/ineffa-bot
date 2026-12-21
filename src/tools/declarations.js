import { Type } from '@google/genai';
import { computeDerivative, computeStatistics, convertUnits, evaluateMath } from './math.js';
import { groupActions, resolveTargetJids } from './groupAdmin.js';
import { analyzeCsvText, buildDocumentAttachment } from './office.js';
import { formatTaskList, normalizePriority, parseDueDate } from './tasks.js';

/**
 * Déclarations d'outils (Function Calling) fournies à Gemini.
 */
export function buildToolDeclarations({
  isGroup = false,
  hasStickers = false,
  hasImageForProfile = false,
} = {}) {
  const decls = [
    // ---- Mathématiques ----
    {
      name: 'calculate_math',
      description:
        'Évalue avec exactitude une expression mathématique (arithmétique, pourcentages, puissances, racines, trigonométrie, logarithmes, factorielles, matrices, nombres complexes). Utilise TOUJOURS cet outil pour tout calcul.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          expression: {
            type: Type.STRING,
            description: 'Expression mathématique à évaluer, ex: "(15/100)*84500", "sqrt(144) + 5^3", "sin(30 deg)", "det([[1,2],[3,4]])".',
          },
        },
        required: ['expression'],
      },
    },
    {
      name: 'convert_units',
      description: 'Convertit une quantité d’une unité vers une autre (distance, vitesse, masse, température, temps, volume, etc.).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          value: { type: Type.NUMBER, description: 'La valeur numérique à convertir.' },
          fromUnit: { type: Type.STRING, description: 'Unité source (ex: "km/h", "degC", "mi", "kg").' },
          toUnit: { type: Type.STRING, description: 'Unité cible (ex: "m/s", "degF", "km", "g").' },
        },
        required: ['value', 'fromUnit', 'toUnit'],
      },
    },
    {
      name: 'analyze_derivative',
      description: 'Calcule la dérivée symbolique d’une fonction mathématique par rapport à une variable.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          expression: { type: Type.STRING, description: 'Expression algébrique, ex: "x^3 + 2*x^2 - 5*x".' },
          variable: { type: Type.STRING, description: 'Variable de dérivation (par défaut "x").' },
        },
        required: ['expression'],
      },
    },
    {
      name: 'solve_statistics',
      description: 'Calcule somme, moyenne, médiane, min, max, écart-type et variance d’une liste de nombres.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          values: {
            type: Type.ARRAY,
            items: { type: Type.NUMBER },
            description: 'Tableau des valeurs numériques.',
          },
        },
        required: ['values'],
      },
    },

    // ---- Bureautique ----
    {
      name: 'create_document_file',
      description:
        'Génère et envoie directement un fichier bureautique en pièce jointe WhatsApp (.csv compatible Excel avec séparateur ";", .md Markdown ou .txt propre). À utiliser dès que l’utilisateur demande un fichier, tableau Excel/CSV, compte-rendu téléchargeable, rapport, lettre ou checklist exportée.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          fileName: { type: Type.STRING, description: 'Nom du fichier souhaité (sans chemin), ex: "budget_mensuel", "compte_rendu_reunion".' },
          format: { type: Type.STRING, description: 'Format du fichier : "csv", "md" ou "txt".' },
          content: { type: Type.STRING, description: 'Contenu complet du document. Pour un CSV, utilise ";" comme séparateur et une ligne d’en-tête.' },
          caption: { type: Type.STRING, description: 'Courte légende d’accompagnement (optionnel).' },
        },
        required: ['fileName', 'format', 'content'],
      },
    },
    {
      name: 'analyze_csv_data',
      description: 'Analyse de façon déterministe un tableau CSV/TSV (lignes, colonnes, sommes, moyennes, min, max des colonnes numériques).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          csvText: { type: Type.STRING, description: 'Contenu brut CSV ou TSV.' },
        },
        required: ['csvText'],
      },
    },

    // ---- Tâches & Rappels persistants ----
    {
      name: 'task_create',
      description:
        'Mémorise une tâche, un devoir ou un rappel dans la base SQLite persistante. Si une échéance est précisée, un rappel automatique sera envoyé sur WhatsApp à l’heure dite.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Intitulé clair et concis de la tâche.' },
          notes: { type: Type.STRING, description: 'Détails supplémentaires éventuels.' },
          dueDate: {
            type: Type.STRING,
            description:
              'Échéance optionnelle au format ISO (YYYY-MM-DD HH:mm) ou français ("demain 9h", "dans 2h", "25/12/2026 14h30", "vendredi 16h").',
          },
          priority: {
            type: Type.STRING,
            description: 'Priorité : "basse", "normale", "haute" ou "urgente".',
          },
          category: {
            type: Type.STRING,
            description: 'Catégorie courte optionnelle (ex: "bureau", "etudes", "perso", "groupe").',
          },
        },
        required: ['title'],
      },
    },
    {
      name: 'task_list',
      description: 'Rappelle et liste les tâches mémorisées dans cette conversation (ou uniquement celles en retard / terminées).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          status: {
            type: Type.STRING,
            description: 'Filtre : "pending" (par défaut), "done" ou "all".',
          },
          category: {
            type: Type.STRING,
            description: 'Filtrer par catégorie éventuelle.',
          },
          onlyMine: {
            type: Type.BOOLEAN,
            description: 'Si true, ne liste que les tâches de l’interlocuteur actuel.',
          },
        },
      },
    },
    {
      name: 'task_complete',
      description: 'Marque une tâche mémorisée comme terminée (par son numéro ID ou un extrait de son titre).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          taskId: { type: Type.NUMBER, description: 'Identifiant numérique de la tâche (ex: 3).' },
          titleQuery: { type: Type.STRING, description: 'Extrait du titre si l’ID n’est pas précisé.' },
        },
      },
    },
    {
      name: 'task_delete',
      description: 'Supprime définitivement une tâche mémorisée par son ID.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          taskId: { type: Type.NUMBER, description: 'Identifiant numérique de la tâche à supprimer.' },
        },
        required: ['taskId'],
      },
    },

    // ---- Apprentissage ----
    {
      name: 'save_learned_knowledge',
      description:
        'Enregistre immédiatement en mémoire un nouveau mot d’argot, une expression dans une autre langue, une règle sociale, une note critique ou un fait utile sur un utilisateur ou le groupe.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          category: {
            type: Type.STRING,
            description:
              'Type de connaissance : "glossary" (mot/argot/langue), "user_fact" (fait sur l’interlocuteur), "group_rule" (règle du groupe), "social_norm" (code social/ton) ou "critical_note" (repère logique pour relativiser).',
          },
          term: { type: Type.STRING, description: 'Mot ou expression (si category = "glossary").' },
          meaning: { type: Type.STRING, description: 'Signification, fait ou règle à mémoriser.' },
          language: { type: Type.STRING, description: 'Langue ou dialecte éventuel.' },
        },
        required: ['category', 'meaning'],
      },
    },
  ];

  if (hasStickers) {
    decls.push({
      name: 'send_reaction_sticker',
      description:
        'Envoie un sticker de réaction d’Ineffa pour accompagner la réponse (avec modération, uniquement quand cela apporte de l’expressivité).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          mood: {
            type: Type.STRING,
            description: 'Humeur du sticker (ex: happy, thinking, laugh, angry, ok, shy, error, default).',
          },
        },
        required: ['mood'],
      },
    });
  }

  if (isGroup) {
    decls.push(
      {
        name: 'group_add_member',
        description: 'Ajoute un ou plusieurs membres au groupe WhatsApp (ADMIN UNIQUEMENT).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            phoneNumbers: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Numéros avec indicatif pays (chiffres uniquement), ex: ["2376XXXXXXXX"].',
            },
          },
          required: ['phoneNumbers'],
        },
      },
      {
        name: 'group_remove_member',
        description: 'Retire du groupe les membres mentionnés ou cités (ADMIN UNIQUEMENT).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            phoneNumbers: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Optionnel si la personne est déjà @mentionnée ou citée dans le message.',
            },
          },
        },
      },
      {
        name: 'group_promote_member',
        description: 'Promeut un membre mentionné ou cité au rang d’administrateur du groupe (ADMIN UNIQUEMENT).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            phoneNumbers: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Optionnel si la personne est déjà @mentionnée ou citée.',
            },
          },
        },
      },
      {
        name: 'group_demote_member',
        description: 'Rétrograde un administrateur mentionné ou cité en membre simple (ADMIN UNIQUEMENT).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            phoneNumbers: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Optionnel si la personne est déjà @mentionnée ou citée.',
            },
          },
        },
      },
      {
        name: 'group_tag_all',
        description: 'Mentionne tous les membres du groupe WhatsApp (ADMIN UNIQUEMENT).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            note: { type: Type.STRING, description: 'Message ou motif de l’appel général.' },
            hidden: { type: Type.BOOLEAN, description: 'Si true, fait un hidetag (mentions invisibles).' },
          },
        },
      },
      {
        name: 'group_set_open_state',
        description: 'Ferme (admins uniquement) ou ouvre (tous les membres) le groupe WhatsApp (ADMIN UNIQUEMENT).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            state: {
              type: Type.STRING,
              description: '"open" pour ouvrir le groupe, "close" pour le fermer.',
            },
          },
          required: ['state'],
        },
      },
      {
        name: 'group_update_subject',
        description: 'Modifie le nom (titre) du groupe WhatsApp (ADMIN UNIQUEMENT).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            subject: { type: Type.STRING, description: 'Nouveau nom du groupe.' },
          },
          required: ['subject'],
        },
      },
      {
        name: 'group_update_description',
        description: 'Modifie la description du groupe WhatsApp (ADMIN UNIQUEMENT).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            description: { type: Type.STRING, description: 'Nouvelle description du groupe.' },
          },
          required: ['description'],
        },
      },
      {
        name: 'group_get_info',
        description: 'Retourne le diagnostic et les informations actuelles du groupe WhatsApp.',
        parameters: {
          type: Type.OBJECT,
          properties: {},
        },
      }
    );

    if (hasImageForProfile) {
      decls.push({
        name: 'group_update_picture',
        description:
          'Définit l’image jointe ou citée comme nouvelle photo de profil du groupe WhatsApp (ADMIN UNIQUEMENT).',
        parameters: {
          type: Type.OBJECT,
          properties: {},
        },
      });
    }
  }

  return [{ functionDeclarations: decls }];
}

/**
 * Exécute les appels d'outils demandés par Gemini.
 */
export function createToolHandler({
  sock,
  chatId,
  senderId,
  senderName,
  mentionedJids,
  quotedSender,
  perms,
  groupMeta = null,
  botUser,
  memory,
  stickerLibrary,
  profileImageBuffer = null,
  timezone = 'UTC',
}) {
  return async (name, args = {}, sideEffects = []) => {
    switch (name) {
      // ---- Maths ----
      case 'calculate_math':
        return evaluateMath(args.expression);

      case 'convert_units':
        return convertUnits(args.value, args.fromUnit, args.toUnit);

      case 'analyze_derivative':
        return computeDerivative(args.expression, args.variable || 'x');

      case 'solve_statistics':
        return computeStatistics(args.values);

      // ---- Bureautique ----
      case 'create_document_file': {
        const doc = buildDocumentAttachment({
          fileName: args.fileName,
          format: args.format,
          content: args.content,
        });
        sideEffects.push({
          type: 'document',
          document: doc,
          caption: args.caption || `📄 Fichier généré par Ineffa : *${doc.fileName}*`,
        });
        return {
          ok: true,
          fileName: doc.fileName,
          format: doc.format,
          sizeBytes: doc.buffer.length,
          alreadyQueued: true,
        };
      }

      case 'analyze_csv_data':
        return analyzeCsvText(args.csvText);

      // ---- Tâches & Rappels ----
      case 'task_create': {
        const dueAt = args.dueDate ? parseDueDate(args.dueDate) : null;
        const created = memory.createTask({
          chatId,
          ownerId: senderId,
          ownerName: senderName,
          title: args.title,
          notes: args.notes || '',
          priority: normalizePriority(args.priority),
          category: args.category || 'general',
          dueAt,
        });
        if (!created) return { ok: false, error: 'Impossible de créer la tâche (titre vide).' };
        return {
          ok: true,
          task: created,
          parsedDueAt: dueAt ? new Date(dueAt).toLocaleString('fr-FR', { timeZone: timezone }) : null,
          reminderScheduled: Boolean(dueAt),
        };
      }

      case 'task_list': {
        const tasks = memory.listTasks(chatId, {
          status: args.status || 'pending',
          ownerId: args.onlyMine ? senderId : null,
          category: args.category || null,
          limit: 30,
        });
        return {
          ok: true,
          count: tasks.length,
          tasks,
          formatted: formatTaskList(tasks, { timezone, showOwner: !args.onlyMine }),
        };
      }

      case 'task_complete': {
        let updated = null;
        if (args.taskId) {
          updated = memory.updateTaskStatus(chatId, Number(args.taskId), 'done');
        } else if (args.titleQuery) {
          updated = memory.completeTaskByTitle(chatId, args.titleQuery);
        }
        if (!updated) {
          return { ok: false, error: 'Tâche introuvable ou déjà terminée.' };
        }
        return { ok: true, task: updated };
      }

      case 'task_delete': {
        const deleted = memory.deleteTask(chatId, Number(args.taskId));
        return deleted
          ? { ok: true, deletedId: Number(args.taskId) }
          : { ok: false, error: `Aucune tâche #${args.taskId} trouvée dans cette discussion.` };
      }

      // ---- Apprentissage ----
      case 'save_learned_knowledge': {
        if (args.category === 'glossary' && args.term) {
          memory.upsertGlossaryTerm(chatId, {
            term: args.term,
            meaning: args.meaning,
            language: args.language || '',
          });
          return { ok: true, saved: 'glossary', term: args.term };
        }
        if (args.category === 'user_fact') {
          memory.upsertUserProfile(chatId, senderId, {
            displayName: senderName,
            newFact: args.meaning,
          });
          return { ok: true, saved: 'user_fact' };
        }
        if (args.category === 'group_rule') {
          const existing = memory.getGroupContext(chatId)?.rules || '';
          const updated = existing ? `${existing} | ${args.meaning}` : args.meaning;
          memory.updateGroupContext(chatId, { rules: updated });
          return { ok: true, saved: 'group_rule' };
        }
        if (args.category === 'social_norm') {
          const existing = memory.getGroupContext(chatId)?.social_norms || '';
          const updated = existing ? `${existing} | ${args.meaning}` : args.meaning;
          memory.updateGroupContext(chatId, { social_norms: updated });
          return { ok: true, saved: 'social_norm' };
        }
        if (args.category === 'critical_note') {
          const existing = memory.getGroupContext(chatId)?.critical_notes || '';
          const updated = existing ? `${existing} | ${args.meaning}` : args.meaning;
          memory.updateGroupContext(chatId, { critical_notes: updated });
          return { ok: true, saved: 'critical_note' };
        }
        return { ok: false, error: 'Catégorie ou paramètre manquant.' };
      }

      // ---- Stickers ----
      case 'send_reaction_sticker': {
        const picked = stickerLibrary?.pickStickerBuffer(args.mood || 'default');
        if (!picked) {
          return { ok: false, error: 'Aucun sticker disponible pour cette humeur.' };
        }
        sideEffects.push({ type: 'sticker', mood: picked.mood, buffer: picked.buffer });
        return { ok: true, sentMood: picked.mood };
      }

      // ---- Gestion de groupe ----
      case 'group_add_member': {
        const targets = resolveTargetJids({ rawArgs: args.phoneNumbers || [] });
        const res = await groupActions.addMembers({ sock, chatId, perms, targets });
        if (res.ok && res.mentions?.length) {
          sideEffects.push({ type: 'mentions', jids: res.mentions });
        }
        return res;
      }

      case 'group_remove_member': {
        const targets = resolveTargetJids({
          mentionedJids,
          rawArgs: args.phoneNumbers || [],
          quotedSender,
        });
        const res = await groupActions.removeMembers({ sock, chatId, perms, targets, botUser });
        if (res.ok && res.mentions?.length) {
          sideEffects.push({ type: 'mentions', jids: res.mentions });
        }
        return res;
      }

      case 'group_promote_member': {
        const targets = resolveTargetJids({
          mentionedJids,
          rawArgs: args.phoneNumbers || [],
          quotedSender,
        });
        const res = await groupActions.promoteMembers({ sock, chatId, perms, targets });
        if (res.ok && res.mentions?.length) {
          sideEffects.push({ type: 'mentions', jids: res.mentions });
        }
        return res;
      }

      case 'group_demote_member': {
        const targets = resolveTargetJids({
          mentionedJids,
          rawArgs: args.phoneNumbers || [],
          quotedSender,
        });
        const res = await groupActions.demoteMembers({ sock, chatId, perms, targets });
        if (res.ok && res.mentions?.length) {
          sideEffects.push({ type: 'mentions', jids: res.mentions });
        }
        return res;
      }

      case 'group_tag_all': {
        const res = await groupActions.tagAll({
          chatId,
          perms,
          participants: perms.participants,
          note: args.note || '',
          hidden: Boolean(args.hidden),
        });
        if (res.ok) {
          sideEffects.push({
            type: 'direct_message',
            text: res.message,
            mentions: res.mentions,
          });
          return { ok: true, taggedCount: res.mentions.length, alreadySent: true };
        }
        return res;
      }

      case 'group_set_open_state': {
        if (String(args.state).toLowerCase() === 'close') {
          return await groupActions.closeGroup({ sock, chatId, perms });
        }
        if (String(args.state).toLowerCase() === 'open') {
          return await groupActions.openGroup({ sock, chatId, perms });
        }
        return { ok: false, error: 'Paramètre state attendu: "open" ou "close".' };
      }

      case 'group_update_subject': {
        return await groupActions.setGroupSubject({ sock, chatId, perms, subject: args.subject });
      }

      case 'group_update_description': {
        return await groupActions.setGroupDescription({ sock, chatId, perms, description: args.description });
      }

      case 'group_update_picture': {
        return await groupActions.setGroupPicture({ sock, chatId, perms, imageBuffer: profileImageBuffer });
      }

      case 'group_get_info': {
        return groupActions.formatGroupInfo(groupMeta);
      }

      default:
        return { ok: false, error: `Outil inconnu : ${name}` };
    }
  };
}
