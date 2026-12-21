import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiKeyRotator, classifyGeminiError } from '../src/gemini/keyRotator.js';

describe('GeminiKeyRotator (rotation 5 clés)', () => {
  it('distribue les appels en round-robin sur 5 clés', async () => {
    const used = [];
    const rotator = new GeminiKeyRotator(['key-A', 'key-B', 'key-C', 'key-D', 'key-E'], {
      clientFactory: (k) => ({ k }),
    });

    for (let i = 0; i < 10; i++) {
      await rotator.execute(async (client) => {
        used.push(client.k);
        return 'ok';
      });
    }

    assert.deepEqual(used, [
      'key-A', 'key-B', 'key-C', 'key-D', 'key-E',
      'key-A', 'key-B', 'key-C', 'key-D', 'key-E',
    ]);
    const status = rotator.getStatus();
    assert.equal(status.length, 5);
    assert.ok(status.every((s) => s.requests === 2 && s.successes === 2));
  });

  it('bascule automatiquement vers la clé suivante en cas de 429 et respecte le cooldown', async () => {
    let fakeNow = 1_000_000;
    const calls = [];
    const rotator = new GeminiKeyRotator(['k1', 'k2', 'k3', 'k4', 'k5'], {
      rateLimitCooldownMs: 60_000,
      nowFn: () => fakeNow,
      clientFactory: (k) => ({ k }),
    });

    const result = await rotator.execute(async (client) => {
      calls.push(client.k);
      if (client.k === 'k1') {
        const err = new Error('RESOURCE_EXHAUSTED: quota exceeded');
        err.status = 429;
        throw err;
      }
      return `ok-${client.k}`;
    });

    assert.equal(result, 'ok-k2');
    assert.deepEqual(calls, ['k1', 'k2']);

    const s1 = rotator.getStatus().find((s) => s.index === 1);
    assert.equal(s1.status, 'rate_limited');
    assert.equal(s1.rateLimits, 1);
    assert.equal(s1.cooldownRemainingSec, 60);

    // Après 61s, k1 redevient prête
    fakeNow += 61_000;
    const s1Later = rotator.getStatus().find((s) => s.index === 1);
    assert.equal(s1Later.status, 'ready');
    assert.equal(s1Later.cooldownRemainingSec, 0);
  });

  it('met en quarantaine une clé invalide (401) sans casser les autres', async () => {
    const rotator = new GeminiKeyRotator(['bad', 'good1', 'good2', 'good3', 'good4'], {
      invalidCooldownMs: 3_600_000,
      clientFactory: (k) => ({ k }),
    });

    const out = await rotator.execute(async (client) => {
      if (client.k === 'bad') {
        const err = new Error('API_KEY_INVALID');
        err.status = 401;
        throw err;
      }
      return client.k;
    });

    assert.equal(out, 'good1');
    const st = rotator.getStatus()[0];
    assert.equal(st.status, 'invalid');
  });

  it('ne brûle pas les autres clés sur une erreur 400 (bad_request)', async () => {
    let attempts = 0;
    const rotator = new GeminiKeyRotator(['k1', 'k2', 'k3', 'k4', 'k5'], {
      clientFactory: (k) => ({ k }),
    });

    await assert.rejects(
      () =>
        rotator.execute(async () => {
          attempts += 1;
          const err = new Error('INVALID_ARGUMENT: safety block');
          err.status = 400;
          throw err;
        }),
      /INVALID_ARGUMENT/
    );
    assert.equal(attempts, 1);
  });

  it('lève ALL_KEYS_EXHAUSTED quand les 5 clés sont en cooldown', async () => {
    const fakeNow = 10_000;
    const rotator = new GeminiKeyRotator(['k1', 'k2', 'k3', 'k4', 'k5'], {
      nowFn: () => fakeNow,
      rateLimitCooldownMs: 30_000,
      clientFactory: (k) => ({ k }),
    });

    await assert.rejects(
      () =>
        rotator.execute(async () => {
          const err = new Error('quota exceeded');
          err.status = 429;
          throw err;
        }),
      (err) => err.code === 'ROTATION_EXHAUSTED'
    );

    await assert.rejects(
      () => rotator.execute(async () => 'never'),
      (err) => err.code === 'ALL_KEYS_EXHAUSTED' && err.retryAfterSec === 30
    );
  });

  it('extrait correctement retryDelay / Retry-After', () => {
    const c = classifyGeminiError(new Error('429 quota exceeded. Please retry in 23.4s.'));
    assert.equal(c.type, 'rate_limit');
    assert.equal(c.retryAfterMs, 25_000);
  });
});
