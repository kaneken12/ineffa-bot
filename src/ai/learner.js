import { createLogger } from '../utils/logger.js';

const log = createLogger('learner');

const LEARNER_SYSTEM_PROMPT = `Tu es le sous-module d'analyse sociale, contextuelle, linguistique et critique d'Ineffa.
Tu analyses des extraits de conversations WhatsApp afin d'en extraire UNIQUEMENT des informations nouvelles, utiles et durables.
Réponds STRICTEMENT en JSON valide selon ce schéma :
{
  "dominant_lang": "langue(s) et registre dominants observés (ou chaîne vide)",
  "group_summary": "sujets principaux / ambiance de la discussion (ou chaîne vide)",
  "social_norms": "codes sociaux, ton attendu, dynamique relationnelle, degré d'humour ou de formalité (ou chaîne vide)",
  "critical_notes": "observations comparatives pour relativiser (ex: exagérations fréquentes, distinction blague vs sérieux, biais récurrents) (ou chaîne vide)",
  "culture": "running jokes, habitudes, références internes du groupe (ou chaîne vide)",
  "rules": "règles ou préférences du groupe mentionnées (ou chaîne vide)",
  "glossary": [
    { "term": "mot/expression/argot", "meaning": "sens probable clair en français", "language": "ex: nouchi, camfranglais, darija, anglais, argot, acronyme", "example": "courte citation" }
  ],
  "users": [
    { "name": "nom affiché exact", "preferred_lang": "langue ou registre", "fact": "fait durable utile (passion, métier, étude, préférence, surnom)" }
  ]
}
Règles :
- N'invente rien. Laisse un tableau vide [] ou une chaîne vide "" s'il n'y a rien de notable.
- Maximum 5 entrées de glossaire et 5 faits utilisateur par analyse.
- Ignore le bruit banal ("ok", "mdr", "salut") sauf si un mot d'argot clair est utilisé avec un sens précis.`;

const SUMMARY_SYSTEM_PROMPT = `Tu es le module de compression de mémoire d'Ineffa.
Fusionne l'ancien résumé avec les nouveaux messages pour produire un résumé concis, factuel et chronologique (max 10 lignes en français).
Conserve les décisions, blagues importantes, sujets récurrents, promesses et relations entre membres.`;

/**
 * Pipeline d'apprentissage adaptatif exécuté en arrière-plan sans bloquer le chat.
 */
export class AdaptiveLearner {
  constructor({ memory, gemini, learnEveryN = 12, summarizeThreshold = 40 }) {
    this.memory = memory;
    this.gemini = gemini;
    this.learnEveryN = learnEveryN;
    this.summarizeThreshold = summarizeThreshold;
    this.runningChats = new Set();
  }

  /**
   * Vérifie s'il faut lancer un cycle d'apprentissage ou de résumé pour un chat.
   */
  maybeSchedule(chatId) {
    if (!chatId || this.runningChats.has(chatId)) return;

    const ctx = this.memory.getGroupContext(chatId);
    const shouldLearn = (ctx?.msg_since_learn ?? 0) >= this.learnEveryN;
    const totalMsgs = this.memory.countMessages(chatId);
    const shouldSummarize = totalMsgs >= this.summarizeThreshold;

    if (!shouldLearn && !shouldSummarize) return;

    this.runningChats.add(chatId);
    this._runCycle(chatId, { shouldLearn, shouldSummarize })
      .catch((err) => log.warn(`Échec cycle apprentissage (${chatId}): ${err.message}`))
      .finally(() => this.runningChats.delete(chatId));
  }

  async _runCycle(chatId, { shouldLearn, shouldSummarize }) {
    if (shouldLearn) {
      await this.learnFromRecent(chatId);
    }
    if (shouldSummarize) {
      await this.summarizeOlder(chatId);
    }
  }

  async learnFromRecent(chatId) {
    const recent = this.memory.getRecentMessages(chatId, Math.max(this.learnEveryN + 6, 16));
    if (recent.length < 4) return;

    const transcript = recent
      .map((m) => `[${m.role === 'model' ? 'Ineffa' : m.sender_name}] ${m.content}`)
      .join('\n');

    const currentCtx = this.memory.getGroupContext(chatId);
    const prompt = `Contexte déjà connu :
- Langue dominante : ${currentCtx?.dominant_lang || '(inconnue)'}
- Résumé ambiance : ${currentCtx?.summary || '(aucun)'}
- Codes sociaux : ${currentCtx?.social_norms || '(aucun)'}
- Notes critiques : ${currentCtx?.critical_notes || '(aucune)'}
- Culture : ${currentCtx?.culture || '(aucune)'}

Nouveaux messages à analyser :
${transcript}`;

    const data = await this.gemini.generateJson({
      systemInstruction: LEARNER_SYSTEM_PROMPT,
      prompt,
    });

    this.memory.resetLearnCounter(chatId);
    if (!data || typeof data !== 'object') return;

    this.applyLearningPayload(chatId, recent, data);
    log.info(`Apprentissage mis à jour pour ${chatId} (${(data.glossary || []).length} terme(s), ${(data.users || []).length} fait(s)).`);
  }

  /**
   * Applique un payload JSON d'apprentissage en base (méthode exposée pour les tests unitaires).
   */
  applyLearningPayload(chatId, recentMessages, data) {
    const currentCtx = this.memory.getGroupContext(chatId);
    const patch = {};
    if (data.dominant_lang) patch.dominant_lang = String(data.dominant_lang).trim();
    if (data.group_summary) patch.summary = String(data.group_summary).trim();
    if (data.social_norms) patch.social_norms = String(data.social_norms).trim();
    if (data.critical_notes) {
      patch.critical_notes = currentCtx?.critical_notes && !data.critical_notes.includes(currentCtx.critical_notes)
        ? `${currentCtx.critical_notes} | ${data.critical_notes}`.slice(-900)
        : String(data.critical_notes).trim();
    }
    if (data.culture) {
      patch.culture = currentCtx?.culture && !data.culture.includes(currentCtx.culture)
        ? `${currentCtx.culture} | ${data.culture}`.slice(-1000)
        : String(data.culture).trim();
    }
    if (data.rules) patch.rules = String(data.rules).trim();
    if (Object.keys(patch).length > 0) {
      this.memory.updateGroupContext(chatId, patch);
    }

    // Glossaire / argot / langues
    if (Array.isArray(data.glossary)) {
      for (const item of data.glossary.slice(0, 6)) {
        if (item?.term && item?.meaning) {
          this.memory.upsertGlossaryTerm(chatId, {
            term: item.term,
            meaning: item.meaning,
            language: item.language || '',
            example: item.example || '',
          });
        }
      }
    }

    // Profils utilisateurs
    if (Array.isArray(data.users)) {
      const nameToId = new Map();
      for (const m of recentMessages) {
        if (m.role === 'user' && m.sender_name && m.sender_id) {
          nameToId.set(m.sender_name.toLowerCase(), m.sender_id);
        }
      }

      for (const u of data.users.slice(0, 6)) {
        if (!u?.name) continue;
        const matchedId = nameToId.get(String(u.name).toLowerCase());
        if (!matchedId) continue;
        this.memory.upsertUserProfile(chatId, matchedId, {
          displayName: u.name,
          preferredLang: u.preferred_lang || '',
          newFact: u.fact || '',
        });
      }
    }
  }

  async summarizeOlder(chatId) {
    const unsummarized = this.memory.getUnsummarizedMessages(chatId, 18);
    if (unsummarized.length < 10) return;

    const oldSummary = this.memory.getChatSummaryRow(chatId)?.summary || '';
    const snippet = unsummarized
      .slice(0, 40)
      .map((m) => `[${m.role === 'model' ? 'Ineffa' : m.sender_name}] ${m.content}`)
      .join('\n');
    const lastMsgId = unsummarized[Math.min(39, unsummarized.length - 1)].id;

    const res = await this.gemini.generateJson({
      systemInstruction: `${SUMMARY_SYSTEM_PROMPT}\nRéponds STRICTEMENT en JSON : {"summary": "..."}`,
      prompt: `Ancien résumé :\n${oldSummary || '(vide)'}\n\nMessages à intégrer :\n${snippet}`,
      temperature: 0.2,
    });

    if (res?.summary) {
      this.memory.saveChatSummary(chatId, res.summary, lastMsgId);
      log.info(`Mémoire long-terme compressée pour ${chatId} jusqu'au message #${lastMsgId}.`);
    }
  }
}
