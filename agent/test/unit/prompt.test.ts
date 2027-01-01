// The operator prompt: rules that came out of play reviews stay in it, and stay short.
import assert from 'node:assert/strict';
import test from 'node:test';
import { OPERATOR_PROMPT } from '../../src/prompt.ts';

test('placement in an own build is the agent\'s: one short rule with its two exceptions', () => {
  const rules = OPERATOR_PROMPT.split('\n').filter((l) => l.startsWith('- Tiles, sides and layout of your own build are yours'));
  assert.equal(rules.length, 1);
  const rule = rules[0]!;
  assert.match(rule, /do not ask or end the task over them/);
  assert.match(rule, /read what blocks it, dry_run the next free side or tile, move your own belt or inserter/);
  assert.match(rule, /undo what does not work/);
  assert.match(rule, /Ask only if the choice would take down what another player or agent built, or needs an item nobody on the planet has\.$/);
  assert.ok(rule.length + 1 < 400, `the rule adds ${rule.length + 1} characters`);
});

test('independent looks go into one response: one line', () => {
  assert.match(OPERATOR_PROMPT, /^- Make all independent looks in one response: /m);
});
