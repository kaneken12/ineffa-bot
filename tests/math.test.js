import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeDerivative, computeStatistics, convertUnits, evaluateMath } from '../src/tools/math.js';

describe('Module mathématique (mathjs)', () => {
  it('évalue arithmétique, pourcentages et puissances', () => {
    assert.equal(evaluateMath('15% de 84500').result, '12675');
    assert.equal(evaluateMath('√144 + 5²').result, '37');
    assert.equal(evaluateMath('2 × 3 + 4').result, '10');
    assert.equal(evaluateMath('0,1 + 0,2').result, '0.3');
  });

  it('bloque les fonctions dangereuses', () => {
    assert.equal(evaluateMath('import("fs")').ok, false);
  });

  it('convertit des unités', () => {
    const res = convertUnits(108, 'km/h', 'm/s');
    assert.equal(res.ok, true);
    assert.ok(res.output.startsWith('30 '));
  });

  it('calcule des dérivées symboliques', () => {
    const res = computeDerivative('x^3 + 2*x', 'x');
    assert.equal(res.ok, true);
    assert.ok(res.derivative.includes('x ^ 2') || res.derivative.includes('x^2'));
  });

  it('calcule des statistiques descriptives', () => {
    const res = computeStatistics([10, 20, 30, 40, 50]);
    assert.equal(res.ok, true);
    assert.equal(res.mean, '30');
    assert.equal(res.median, '30');
    assert.equal(res.sum, '150');
  });
});
