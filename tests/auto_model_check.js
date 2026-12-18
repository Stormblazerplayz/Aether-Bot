// Unit check: Auto model picks a tier per message, and maps it onto the same kind (plan or API) of Claude model.
// Usage: node tests/auto_model_check.js
const L = require('../web/lib.js');
let failed = 0, total = 0;
const check = (name, ok, extra) => { total++; if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(extra))); };
const tier = (t, o) => L.autoPickTier(t, o).tier;
check('hi -> haiku', tier('hi') === 'haiku', tier('hi'));
check('thanks! -> haiku', tier('thanks a lot!') === 'haiku');
check('what time is it in Tokyo? -> haiku', tier('what time is it in Tokyo?') === 'haiku');
check('write me a poem about cats -> sonnet', tier('write me a poem about cats') === 'sonnet', tier('write me a poem about cats'));
check('a 300 char chatty message -> sonnet', tier('x '.repeat(150)) === 'sonnet', tier('x '.repeat(150)));
check('debug request with detail -> opus', tier('Please debug this crash in my game loop, the player falls through the floor after a respawn and I do not know why') === 'opus');
check('a 1500 char message -> opus', tier('a'.repeat(1500)) === 'opus');
check('code block over 300 chars -> opus', tier('```js\n' + 'let a = 1;\n'.repeat(40) + '```') === 'opus');
check('a 5000 char message -> fable', tier('a'.repeat(5000)) === 'fable');
check('"the whole app from scratch" -> fable', tier('Build the whole app from scratch') === 'fable');
check('a picture makes a short message not haiku', tier('what is this?', { attachments: 1 }) === 'sonnet');
check('every answer has a reason', ['hi', 'make a game', 'a'.repeat(5000)].every((t) => L.autoPickTier(t).why.length > 3));
check('plan model keeps being a plan model', L.autoModelFor('claude-plan:claude-sonnet-5-5', 'haiku') === 'claude-plan:claude-haiku-5-5');
check('API model stays API', L.autoModelFor('claude-haiku-5-5', 'opus') === 'claude-opus-5-5');
check('fable id', L.autoModelFor('claude-plan:claude-opus-5-5', 'fable') === 'claude-plan:claude-fable-5-2');
check('a local model is never changed', L.autoModelFor('local:gguf:Qwen3-8B-Q4_K_M.gguf', 'opus') === '');
check('an unknown tier gives nothing', L.autoModelFor('claude-haiku-5-5', 'gold') === '');
// deliberate break: a wrong expectation must fail
const broke = tier('hi') === 'opus';
check('the test can fail (hi is not opus)', broke === false);
console.log(failed ? 'AUTO MODEL FAILED (' + failed + ' of ' + total + ')' : 'AUTO MODEL OK (' + total + ' checks)');
process.exit(failed ? 1 : 0);
