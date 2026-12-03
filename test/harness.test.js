// The old harness ran the hackathon workflow on the fictional Norland article,
// with stand-in models and no audio. It still lives in archive/n8n. This test
// runs that same path, so we know the archive was moved without breaking it,
// and it checks the new checker agrees on the honest claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
import { validateClaims } from '../checker/validate.js';
import { article, goodClaim } from '../checker/fixture.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'archive', 'n8n', 'code');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

// The archived files expect n8n's $() and $input. This pretends to be n8n.
function runPipeline(mode) {
  const outputs = {};
  function run(name, file, input, patch) {
    let src = read(file);
    if (patch) src = patch(src);
    const $ = n => {
      if (!outputs[n]) throw new Error(`no output for ${n}`);
      return { first: () => outputs[n][0], all: () => outputs[n] };
    };
    const $input = { first: () => input[0], all: () => input };
    const fn = new Function('$', '$input', '$execution', 'require', `return (function(){${src}\n})();`);
    const out = fn($, $input, { id: 'local' }, require);
    outputs[name] = out;
    return out;
  }
  const prepared = run('Prepare article & request', '01_prepare.js', [], s => s.replace("TEST_MODE: 'none'", `TEST_MODE: '${mode}'`));
  const mocked = run('Mock extraction', '02_mock_extraction.js', prepared);
  const validated = run('Validate claims', '03_validate_claims.js', mocked);
  const gated = run('Build script & gate', '04_script_and_gate.js', validated);
  return run('Package briefing', '05_package_output.js', gated);
}

test('archived happy path still allows a script', () => {
  const out = runPipeline('none');
  const text = out[0].json.debug_internal.tts_text;
  assert.match(text, /0\.4 percent/);
  assert.match(text, /not investment advice/);
});

for (const mode of ['bad_quote', 'wrong_basis', 'advice_in_script']) {
  test(`archived gate blocks ${mode}`, () => {
    assert.throws(() => runPipeline(mode), /TTS BLOCKED/);
  });
}

test('the importable checker verifies the honest Norland claim', () => {
  const [out] = validateClaims(article, [goodClaim]);
  assert.equal(out.status, 'verified');
  assert.equal(out.source_url, article.permalink);
});
