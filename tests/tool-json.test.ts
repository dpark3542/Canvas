import test from 'node:test';
import assert from 'node:assert/strict';
import { prettyToolJson } from '../src/tool-json.ts';

test('pretty-prints JSON without altering numbers, keys, or string escapes', () => {
  assert.equal(prettyToolJson(String.raw`{"2":9007199254740993, "1":[{}, []], "1":"a\\"}`),
    ['{', '  "2": 9007199254740993,', '  "1": [', '    {},', '    []', '  ],', String.raw`  "1": "a\\"`, '}'].join('\n'));
  for (const raw of ['ordinary text', '["incomplete"', '{broken}', 'true', '"hello"']) assert.equal(prettyToolJson(raw), undefined);
});
