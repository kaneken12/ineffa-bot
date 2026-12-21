import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTrigger, parseIncomingMessage, stripBotMention } from '../src/bot/triggers.js';
import { evaluateGroupPermissions, groupActions, resolveTargetJids } from '../src/tools/groupAdmin.js';
import { buildGeminiContents } from '../src/bot/handler.js';

describe('Triggers & Permissions de groupe', () => {
  const botUser = { id: '237690000001:4@s.whatsapp.net', lid: '1122334455:1@lid' };
  const botIds = new Set(['237690000001@s.whatsapp.net', '1122334455@lid']);

  it('détecte mention JID, mention LID, réponse et tag par nom en groupe', () => {
    const groupId = '9999@g.us';

    // Mention via LID
    const m1 = parseIncomingMessage({
      message: {
        extendedTextMessage: {
          text: '@1122334455 salut',
          contextInfo: { mentionedJid: ['1122334455@lid'] },
        },
      },
    });
    assert.equal(evaluateTrigger({ remoteJid: groupId, parsed: m1, botIds }).reason, 'mention');
    assert.equal(stripBotMention(m1.text, botIds), 'salut');

    // Réponse à un message du bot
    const m2 = parseIncomingMessage({
      message: {
        extendedTextMessage: {
          text: 'merci !',
          contextInfo: { participant: '237690000001:12@s.whatsapp.net' },
        },
      },
    });
    assert.equal(evaluateTrigger({ remoteJid: groupId, parsed: m2, botIds }).reason, 'reply');

    // Tag par nom
    const m3 = parseIncomingMessage({ message: { conversation: 'Ineffa, combien font 2+2 ?' } });
    assert.equal(evaluateTrigger({ remoteJid: groupId, parsed: m3, botIds }).reason, 'name_tag');

    // Document avec mention dans la légende
    const mDoc = parseIncomingMessage({
      message: {
        documentMessage: {
          fileName: 'rapport.csv',
          mimetype: 'text/csv',
          caption: '@237690000001 analyse ce tableau',
          contextInfo: { mentionedJid: ['237690000001@s.whatsapp.net'] },
        },
      },
    });
    assert.equal(mDoc.media.hasDocument, true);
    assert.equal(evaluateTrigger({ remoteJid: groupId, parsed: mDoc, botIds }).reason, 'mention');

    // Message banal sans tag
    const m4 = parseIncomingMessage({ message: { conversation: 'On mange quoi ce soir ?' } });
    assert.equal(evaluateTrigger({ remoteJid: groupId, parsed: m4, botIds }).shouldRespond, false);
  });

  it('vérifie strictement les droits admin avant fermeture/ajout/tagall', async () => {
    const groupMeta = {
      subject: 'Test',
      participants: [
        { id: '237600000010@s.whatsapp.net', admin: 'admin' },
        { id: '237600000020@s.whatsapp.net', admin: null },
        { id: '237690000001@s.whatsapp.net', admin: null }, // bot non admin
      ],
    };

    const nonAdminPerms = evaluateGroupPermissions(groupMeta, '237600000020@s.whatsapp.net', botUser);
    const adminNoBotPerms = evaluateGroupPermissions(groupMeta, '237600000010@s.whatsapp.net', botUser);

    const denyUser = await groupActions.closeGroup({ sock: {}, chatId: '1@g.us', perms: nonAdminPerms });
    assert.equal(denyUser.ok, false);
    assert.match(denyUser.error, /administrateurs/i);

    const denyBot = await groupActions.closeGroup({ sock: {}, chatId: '1@g.us', perms: adminNoBotPerms });
    assert.equal(denyBot.ok, false);
    assert.match(denyBot.error, /administratrice/i);

    const denySubject = await groupActions.setGroupSubject({ sock: {}, chatId: '1@g.us', perms: adminNoBotPerms, subject: 'Nouveau nom' });
    assert.equal(denySubject.ok, false);
    assert.match(denySubject.error, /administratrice/i);

    // Changement de nom réussi quand bot + sender sont admins
    let updatedSubject = null;
    const adminBothMeta = {
      subject: 'Test',
      participants: [
        { id: '237600000010@s.whatsapp.net', admin: 'admin' },
        { id: '237690000001@s.whatsapp.net', admin: 'admin' },
      ],
    };
    const bothAdminPerms = evaluateGroupPermissions(adminBothMeta, '237600000010@s.whatsapp.net', botUser);
    const okSubject = await groupActions.setGroupSubject({
      sock: { groupUpdateSubject: async (_id, name) => { updatedSubject = name; } },
      chatId: '1@g.us',
      perms: bothAdminPerms,
      subject: 'Atelier Krumkake',
    });
    assert.equal(okSubject.ok, true);
    assert.equal(updatedSubject, 'Atelier Krumkake');

    // tagall ne nécessite pas que le bot soit admin
    const tagRes = await groupActions.tagAll({
      chatId: '1@g.us',
      perms: adminNoBotPerms,
      participants: groupMeta.participants,
      note: 'Réunion 20h',
    });
    assert.equal(tagRes.ok, true);
    assert.equal(tagRes.mentions.length, 3);

    // Résolution des cibles numéros
    const targets = resolveTargetJids({ rawArgs: ['+237 699-11-22-33', '237655443322'] });
    assert.deepEqual(targets, ['237699112233@s.whatsapp.net', '237655443322@s.whatsapp.net']);
  });

  it('fusionne proprement les tours consécutifs pour Gemini', () => {
    const contents = buildGeminiContents(
      [
        { role: 'model', content: 'orphan model turn' },
        { role: 'user', sender_name: 'A', content: 'bonjour' },
        { role: 'user', sender_name: 'B', content: 'salut' },
        { role: 'model', content: 'Analyse terminée.' },
      ],
      '[C] ça va ?'
    );
    assert.equal(contents.length, 3);
    assert.equal(contents[0].role, 'user');
    assert.equal(contents[0].parts.length, 2);
    assert.equal(contents[1].role, 'model');
    assert.equal(contents[2].role, 'user');
  });
});
