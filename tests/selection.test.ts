import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandOffsets, paragraphRanges, type TextRange } from '../src/selection.ts';
import { matches } from '../src/shortcuts.ts';
import { numericIdentifierExample } from './selection-examples.ts';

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
test('nested C++ template declarations expand through balanced type levels', () => {
  const text = '// before\nvoid solve(istream& in, ostream& out) {\n  deque<pair<long long, long long>> q;\n}\n// after';
  assert.deepEqual(expansions(text, text.indexOf('long')), [
    'long', 'long long', 'long long, long long', 'pair<long long, long long>',
    'deque<pair<long long, long long>>', 'deque<pair<long long, long long>> q;',
    '{\n  deque<pair<long long, long long>> q;\n}',
    'void solve(istream& in, ostream& out) {\n  deque<pair<long long, long long>> q;\n}', text,
  ]);
});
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
test('a caret at a word start selects that word, not the preceding word plus whitespace', () => {
  assert.deepEqual(expansions('this is a test', 5), ['is', 'this is a ', 'this is a test']);
  assert.deepEqual(expansions('this longer word', 5), ['longer', 'this longer word']);
  assert.equal(expansions('a  significantly longer test', 3)[0], 'significantly');
  assert.equal(expansions('this is a test', 4)[0], 'this');
  assert.equal(expansions('this is a test', 13)[0], 'test');
  assert.deepEqual(expansions('one two three four five six', 8),
    ['three', 'two three four ', 'one two three four five six']);
  assert.deepEqual(expansions('this is a test. Another sentence.', 5),
    ['is', 'this is a ', 'this is a test.', 'this is a test. Another sentence.']);
  assert.deepEqual(expansions('this is a test', 0), ['this', 'this is ', 'this is a test']);
  assert.deepEqual(expansions('this is a test', 10), ['test', 'a test', 'this is a test']);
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
  assert.deepEqual(expansions(text, text.indexOf('only') + 1, { line }), ['only', 'the only sentence', text.slice(0, line.end), text]);
});

test('trailing and interior whitespace expands from the actual separator without losing it', () => {
  assert.deepEqual(expansions('this is a test ', 15), [' ', 'test ', 'this is a test ']);
  assert.deepEqual(expansions('this is a test  ', 16), ['  ', 'test  ', 'this is a test  ']);
  assert.deepEqual(expansions('Start  here.', 6), ['  ', 'Start  ', 'Start  here.']);
  assert.deepEqual(expansions('  indented text.', 1), ['  ', '  indented', '  indented text.']);
  const terminated = 'This is a test. ';
  assert.deepEqual(expansions(terminated, terminated.length), [' ', 'test. ', terminated]);
  const compound = 'This is foo.bar. ';
  assert.deepEqual(expansions(compound, compound.length), [' ', 'bar. ', 'foo.bar. ', compound]);
  const paragraphs = 'First line  \n\nSecond.';
  assert.deepEqual(expansions(paragraphs, 12), ['  ', 'line  ', 'First line  ', paragraphs]);
});

test('nested lexical joins preserve surrounding punctuation independently of filenames', () => {
  const text = 'The userscript is ready at codeforces-to-trace.user.js.';
  assert.deepEqual(expansions(text, text.indexOf('user.js') + 2), ['user', '.user.', 'trace.user.js', 'codeforces-to-trace.user.js.', text]);
  const qualified = 'The name is namespace::group-member.property.value.';
  assert.deepEqual(expansions(qualified, qualified.indexOf('property') + 2), [
    'property', '.property.', 'member.property.value', 'group-member.property.value', 'namespace::group-member.property.value.', qualified,
  ]);
  const underscored = 'The key is alpha_beta_gamma.';
  assert.deepEqual(expansions(underscored, underscored.indexOf('beta') + 1), ['beta', '_beta_', 'alpha_beta_gamma.', underscored]);
  const mixed = 'The value is foo.bar-baz now.';
  assert.deepEqual(expansions(mixed, mixed.indexOf('bar') + 1), ['bar', 'foo.bar', 'foo.bar-baz', mixed]);
});

test('arbitrary caret positions form a finite, strictly nested chain on grapheme boundaries', () => {
  const cases = [
    '  alpha.beta-gamma.  ', 'A :: B / C', 'Hi 👩‍💻 café cafe\u0301.',
    '你好世界。下一个句子。', '   ', 'one   two\n\nthree.  ', 'f(x+y), a_b::c.',
  ];
  for (const text of cases) {
    const boundaries = new Set([...new Intl.Segmenter(undefined, {granularity:'grapheme'}).segment(text)].map(part => part.index));
    boundaries.add(text.length);
    for (const position of boundaries) {
      let range: TextRange = {start:position,end:position};
      for (let step = 0; step <= text.length; step++) {
        const next = expandOffsets(text, range);
        if (!next) break;
        assert(next.start <= range.start && next.end >= range.end && next.end - next.start > range.end - range.start);
        assert(boundaries.has(next.start) && boundaries.has(next.end), JSON.stringify({text,range,next}));
        range = next;
      }
      assert.deepEqual(range, {start:0,end:text.length}, JSON.stringify({text,position}));
    }
  }
});

test('clauses precede the sentence and cannot be skipped by a crossing visual line', () => {
  const text = 'The shell runs in an environment with restricted network access, and its DNS lookup for codeforces.com failed.';
  const first = 'The shell runs in an environment with restricted network access';
  const cursor = text.indexOf('environment') + 2;
  const expected = ['environment', 'an environment with ', first, text];
  assert.deepEqual(expansions(text, cursor), expected);
  const crossing = { start: text.indexOf('in an'), end: text.indexOf('DNS') + 3 };
  assert.deepEqual(expansions(text, cursor, { line: crossing }), expected);
  assert.deepEqual(expansions(text, text.indexOf('DNS') + 1).slice(-2), ['and its DNS lookup for codeforces.com failed.', text]);
  const quoted = 'Read "alpha, beta" and f(x, y), then write the output.';
  assert(expansions(quoted, quoted.indexOf('alpha') + 1).includes('Read "alpha, beta" and f(x, y)'));
  assert(!expansions(quoted, quoted.indexOf('alpha') + 1).includes('Read "alpha'));
  const semicolon = 'Check the file; then open the folder.';
  assert.deepEqual(expansions('Stored rating unavailable; current rating 800', 9), ['rating', 'Stored rating unavailable', 'Stored rating unavailable; current rating 800']);
  assert(expansions(semicolon, semicolon.indexOf('file') + 1).includes('Check the file'));
  for (const separator of [': ', '—', ' – ', '，', '；', '：', '、']) {
    const fragment = 'Stored rating unavailable', full = fragment + separator + 'current rating 800';
    assert(expansions(full, 9).includes(fragment), separator);
  }
  const code = 'int alpha, beta;';
  assert(!expansions(code, code.indexOf('alpha') + 1, { prose: false }).includes('int alpha'));
});

test('digit pairs, digit runs, identifiers and nested clauses each have their own level', () => {
  const {text, cursor, chain} = numericIdentifierExample;
  assert.deepEqual(expansions(text, cursor), chain);
  const crossingLine = {start: text.indexOf('I’d'), end: text.indexOf('positive') + 8};
  assert.deepEqual(expansions(text, cursor, {line: crossingLine}), chain);
  const another = 'Before the build, please inspect A1234Z; then run the checks.';
  assert.deepEqual(expansions(another, another.indexOf('1234') + 2), [
    '23', '1234', 'A1234Z', 'inspect A1234Z', 'please inspect A1234Z', 'Before the build, please inspect A1234Z', another,
  ]);
  const number = 'The input is 56789.';
  assert.deepEqual(expansions(number, number.indexOf('56789') + 2), ['67', '56789', 'is 56789.', number]);
  const unicode = 'Read case ab१२३४z now.';
  assert.deepEqual(expansions(unicode, unicode.indexOf('१२३४') + 2).slice(0, 3), ['२३', '१२३४', 'ab१२३४z']);
  const astral = 'Inspect 𝟙𝟚𝟛𝟜 now.';
  assert.deepEqual(expansions(astral, astral.indexOf('𝟙') + 4), ['𝟚𝟛', '𝟙𝟚𝟛𝟜', astral]);
  // No duplicate step for a run of exactly two digits.
  assert.deepEqual(expansions('42D', 1), ['42', '42D']);
});
