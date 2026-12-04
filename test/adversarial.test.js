// The original adversarial.js, pointed at the checker you can import.
// Each case is an attack. The claim must come back rejected, except the last
// one, which is an honest sentence and must be verified.
// The cases live in checker/fixture.js, so test/briefing-gate.test.js runs the
// same attacks against the gate on the live path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateClaims } from '../checker/validate.js';
import { article, attackCases } from '../checker/fixture.js';

for (const { name, claim, expect } of attackCases) {
  test(name, () => {
    const [out] = validateClaims(article, [claim], 'sty_test');
    assert.equal(out.status, expect, `${name}: ${out.errors.join(', ')}`);
    if (expect === 'verified') assert.equal(out.errors.length, 0);
    else assert.ok(out.errors.length > 0);
  });
}
