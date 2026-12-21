import { createLogger } from '../utils/logger.js';

const log = createLogger('gemini-client');

/**
 * Client Gemini construit au-dessus du GeminiKeyRotator.
 * Gère les appels texte, image multimodale et les boucles de function calling.
 */
export class GeminiClient {
  constructor(rotator, { model = 'gemini-2.5-flash', learnerModel = 'gemini-2.5-flash' } = {}) {
    this.rotator = rotator;
    this.model = model;
    this.learnerModel = learnerModel;
  }

  /**
   * Génère une réponse avec support complet des outils (function calling).
   */
  async generateWithTools({
    systemInstruction,
    contents,
    tools = [],
    toolHandler = null,
    maxToolRounds = 5,
    temperature = 0.78,
    maxOutputTokens = 1024,
    model = this.model,
  }) {
    const conversation = contents.map((c) => ({ ...c, parts: [...c.parts] }));
    const sideEffects = [];

    for (let round = 0; round <= maxToolRounds; round++) {
      const response = await this.rotator.execute(
        (ai) =>
          ai.models.generateContent({
            model,
            contents: conversation,
            config: {
              systemInstruction,
              temperature,
              maxOutputTokens,
              ...(tools.length > 0 ? { tools } : {}),
            },
          }),
        { label: `chat-r${round}` }
      );

      const functionCalls = response.functionCalls || [];
      if (functionCalls.length === 0 || !toolHandler || round === maxToolRounds) {
        const text = (response.text || '').trim();
        return { text, sideEffects };
      }

      // Ajoute la réponse modèle contenant les demandes d'outils
      const modelContent = response.candidates?.[0]?.content;
      if (modelContent) {
        conversation.push(modelContent);
      } else {
        conversation.push({
          role: 'model',
          parts: functionCalls.map((fc) => ({ functionCall: fc })),
        });
      }

      // Exécute chaque outil demandé
      const responseParts = [];
      for (const call of functionCalls) {
        log.debug(`Appel outil: ${call.name}(${JSON.stringify(call.args || {})})`);
        let toolResult;
        try {
          toolResult = await toolHandler(call.name, call.args || {}, sideEffects);
        } catch (err) {
          log.warn(`Erreur outil ${call.name}: ${err.message}`);
          toolResult = { ok: false, error: err.message };
        }
        responseParts.push({
          functionResponse: {
            name: call.name,
            response: { result: toolResult },
          },
        });
      }

      conversation.push({
        role: 'user',
        parts: responseParts,
      });
    }

    return { text: '', sideEffects };
  }

  /**
   * Appel léger pour l'apprentissage JSON en arrière-plan (sans outils).
   */
  async generateJson({ systemInstruction, prompt, temperature = 0.2 }) {
    const response = await this.rotator.execute(
      (ai) =>
        ai.models.generateContent({
          model: this.learnerModel,
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          config: {
            systemInstruction,
            temperature,
            responseMimeType: 'application/json',
          },
        }),
      { label: 'learner-json' }
    );

    const raw = (response.text || '').trim();
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      // Filet de sécurité si le modèle entoure le JSON de backticks
      const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
      return JSON.parse(cleaned);
    }
  }
}
