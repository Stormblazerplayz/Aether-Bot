// Checks the tidy model names in web/lib.js. Run: node tests/model_names_check.js
'use strict';
const assert = require('node:assert');
const { cleanModelName } = require('../web/lib.js');
const cases = [
  ['hf.co/LiquidAI/LFM3-Omni-2B-GGUF:LFM3-Omni-2B-Q4_K_M.gguf', 'LFM3 Omni 2B', 'Q4'],
  ['Qwen2.5-Coder-7B-Instruct-Q4_K_M', 'Qwen 2.5 Coder 7B', 'Q4'],
  ['qwen3.5:4b', 'Qwen 3.5 4B', ''],
  ['qwen3-8b-Q4_K_M', 'Qwen3 8B', 'Q4'],
  ['Llama-3.2-3B-Instruct-Q8_0.gguf', 'Llama 3.2 3B', 'Q8'],
  ['', '', ''],
];
for (const [raw, name, quant] of cases) {
  const got = cleanModelName(raw);
  assert.strictEqual(got.name, name, raw);
  assert.strictEqual(got.quant, quant, raw);
}
console.log('MODEL NAMES OK (' + cases.length + ' cases)');
// A deliberate break proves the check can fail.
assert.throws(() => assert.strictEqual(cleanModelName('qwen3-8b-Q4_K_M').name, 'qwen3-8b-Q4_K_M'));
