import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandOffsets, paragraphRanges, type TextRange } from '../src/selection.ts';
import { matches } from '../src/shortcuts.ts';

function expansions(text: string, cursor: number, context = {}) {
  const output: string[] = [];
  let range: TextRange = { start: cursor, end: cursor };
  for (let i = 0; i < 20; i++) {
    const next = expandOffsets(text, range, context);
    if (!next) return output;
    assert(next.start <= range.start && next.end >= range.end);
    assert(next.start < range.start || next.end > range.end);
    output.push(text.slice(next.start, next.end));
    range = next;
  }
  assert.fail('Expansion did not terminate.');
}
test('word → sentence → paragraph → message, with strict containment', () => {
  const text = 'First sentence. Second sentence.\n\nLast paragraph.';
  assert.deepEqual(expansions(text, 8), ['sentence', 'First sentence.', 'First sentence. Second sentence.', text]);
  assert.equal(expandOffsets(text, { start: 3, end: 19 })?.end, text.indexOf('\n\n'));
  assert.equal(expandOffsets(text, { start: 0, end: text.length }), undefined);
});
test('paragraph whitespace and selections spanning paragraphs', () => {
  const text = '  One paragraph.\n  More text.  \n \n  Another.\n';
  const ranges = paragraphRanges(text);
  assert.deepEqual(ranges.map(r => text.slice(r.start, r.end)), ['One paragraph.\n  More text.', 'Another.']);
  assert.deepEqual(expandOffsets(text, { start: 10, end: text.length - 2 }), { start: 0, end: text.length });
  assert.equal(expandOffsets('', { start: 0, end: 0 }), undefined);
  assert.equal(expandOffsets('abc', { start: -1, end: 1 }), undefined);
});
test('DOM-provided Markdown boundaries come between paragraph and message', () => {
  const text = 'One sentence.\n\nOther list item.\n\nOutside list.';
  const end = text.indexOf('\n\nOutside');
  const result = expansions(text, 2, { blocks: [{ start: 0, end }] });
  assert.deepEqual(result, ['One', 'One sentence.', text.slice(0, end), text]);
});
test('balanced expressions expand through arguments, delimiters, calls, and prose', () => {
  assert.deepEqual(expansions('Use f(x+y) here.', 6), ['x', 'x+y', '(x+y)', 'f(x+y)', 'Use f(x+y) here.']);
  const nested = 'Use f(a, g(x+y)) here.';
  assert.deepEqual(expansions(nested, nested.indexOf('x')), ['x', 'x+y', '(x+y)', 'g(x+y)', 'a, g(x+y)', '(a, g(x+y))', 'f(a, g(x+y))', nested]);
  const indexed = 'Take v[i+1] now.';
  assert.deepEqual(expansions(indexed, indexed.indexOf('i')), ['i', 'i+1', '[i+1]', 'v[i+1]', indexed]);
  const quoted = 'Use f(")", x+y) here.';
  assert.deepEqual(expansions(quoted, quoted.indexOf('x')), ['x', 'x+y', '")", x+y', '(")", x+y)', 'f(")", x+y)', quoted]);
  assert.deepEqual(expansions('Use f(x+y here.', 6), ['x', 'Use f(x+y here.']);
});
test('Unicode and combining marks never get split by expansion', () => {
  for (const text of ['café noir.', 'cafe\u0301 noir.', '你好世界。下一个句子。', 'Hello 🚀 world.']) {
    const ranges = expansions(text, text.includes('🚀') ? 7 : 1);
    assert(ranges.length > 0);
    assert.equal(ranges.at(-1), text);
    for (const selected of ranges) assert(!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u.test(selected));
  }
});
test('end-of-word caret and already-selected word expand predictably', () => {
  assert.equal(expansions('hello world.', 5)[0], 'hello');
  const text = 'hello world. Another sentence.';
  assert.deepEqual(expandOffsets(text, { start: 0, end: 5 }), { start: 0, end: 12 });
});
test('centralized shortcuts reject extra modifiers and composing input', () => {
  const event = { key: 'ArrowUp', altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, isComposing: false };
  assert(matches(event, 'expand'));
  assert(!matches({ ...event, ctrlKey: true }, 'expand'));
  assert(!matches({ ...event, isComposing: true }, 'expand'));
  assert(!matches({ ...event, shiftKey: false }, 'expand'));
  assert(matches({ ...event, key: 'b', altKey: false, shiftKey: false, metaKey: true }, 'sidebar'));
  const period = { ...event, key: '.', altKey: false, shiftKey: false, metaKey: true };
  assert(matches(period, 'expand'));
  assert(matches({ ...period, key: '>', shiftKey: true }, 'shrink'));
  assert(matches({ ...period, metaKey: false, ctrlKey: true }, 'expand'));
  assert(matches({ ...period, key: '>', metaKey: false, ctrlKey: true, shiftKey: true }, 'shrink'));
  assert(matches({ ...period, key: ':', code: 'Period', metaKey: false, ctrlKey: true, shiftKey: true }, 'shrink'));
  assert(!matches({ ...period, altKey: true }, 'expand'));
  assert(!matches({ ...period, ctrlKey: true }, 'expand'));
  assert(!matches({ ...period, isComposing: true }, 'expand'));
});

test('a line comes before a longer sentence, with no indentation-only expansion', () => {
  const text = '  First line of the only sentence\nfollowed by a second line.';
  const line = { start: 0, end: text.indexOf('\n') };
  assert.deepEqual(expansions(text, text.indexOf('only') + 1, { line }), ['only', text.slice(0, line.end), text]);
});
