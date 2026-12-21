import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/db/memory.js';
import { AdaptiveLearner } from '../src/ai/learner.js';
import { buildIneffaSystemPrompt } from '../src/persona/ineffa.js';

describe('MemoryStore & AdaptiveLearner', () => {
  it('sauvegarde l’historique, le glossaire, les profils et le contexte de groupe', () => {
    const memory = new MemoryStore(':memory:');
    const chatId = '12345@g.us';

    memory.saveMessage({ chatId, senderId: 'u1@s.whatsapp.net', senderName: 'Aino', role: 'user', content: 'Je prépare un krumkake' });
    memory.saveMessage({ chatId, senderId: 'ineffa-bot', senderName: 'Ineffa', role: 'model', content: 'Analyse en cours : ne brûlez pas la cuisine.' });

    const recent = memory.getRecentMessages(chatId, 10);
    assert.equal(recent.length, 2);
    assert.equal(recent[0].sender_name, 'Aino');
    assert.equal(recent[1].role, 'model');

    // Simule un payload d'apprentissage produit par Gemini
    const learner = new AdaptiveLearner({ memory, gemini: null });
    learner.applyLearningPayload(chatId, recent, {
      dominant_lang: 'français familier',
      group_summary: 'Cuisine et mécanique à Nod-Krai',
      social_norms: 'Ton amical et taquin, tutoiement général',
      critical_notes: 'Aino minimise souvent les risques culinaires',
      culture: 'Rire des inventions d’Aino',
      glossary: [{ term: 'krumkake', meaning: 'pâtisserie fine enroulée', language: 'norvégien' }],
      users: [{ name: 'Aino', preferred_lang: 'français', fact: 'adore bricoler des automates' }],
    });

    const gCtx = memory.getGroupContext(chatId);
    assert.equal(gCtx.dominant_lang, 'français familier');
    assert.ok(gCtx.social_norms.includes('taquin'));
    assert.ok(gCtx.critical_notes.includes('culinaires'));
    assert.ok(gCtx.culture.includes('Aino'));

    const gloss = memory.getGlossary(chatId);
    assert.equal(gloss.length, 1);
    assert.equal(gloss[0].term, 'krumkake');

    const profiles = memory.getUserProfiles(chatId);
    assert.equal(profiles.length, 1);
    assert.ok(profiles[0].facts.includes('automates'));

    // Vérifie l'injection dans le prompt d'Ineffa
    const prompt = buildIneffaSystemPrompt({
      chatType: 'group',
      groupMeta: { subject: 'Atelier Krumkake', size: 5 },
      senderName: 'Aino',
      groupContext: gCtx,
      userProfiles: profiles,
      glossary: gloss,
      stickerMoods: ['happy', 'thinking'],
    });
    assert.ok(prompt.includes('Ineffa'));
    assert.ok(prompt.includes('Birgitta'));
    assert.ok(prompt.includes('relativis'));
    assert.ok(prompt.includes('taquin'));
    assert.ok(prompt.includes('culinaires'));
    assert.ok(prompt.includes('krumkake'));
    assert.ok(prompt.includes('automates'));
    assert.ok(prompt.includes('happy, thinking'));

    memory.close();
  });

  it('compresse la mémoire via saveChatSummary et gère clearChatMessages', () => {
    const memory = new MemoryStore(':memory:');
    const chatId = 'group@g.us';
    for (let i = 1; i <= 25; i++) {
      memory.saveMessage({ chatId, senderId: 'u1@s.whatsapp.net', senderName: 'Marc', role: 'user', content: `Message ${i}` });
    }

    const old = memory.getUnsummarizedMessages(chatId, 18);
    assert.equal(old.length, 7);

    memory.saveChatSummary(chatId, 'Marc a envoyé 7 premiers messages.', old[old.length - 1].id);
    assert.equal(memory.getChatSummaryRow(chatId).summary, 'Marc a envoyé 7 premiers messages.');

    memory.clearChatMessages(chatId);
    assert.equal(memory.countMessages(chatId), 0);
    assert.equal(memory.getChatSummaryRow(chatId), null);
    memory.close();
  });
});
