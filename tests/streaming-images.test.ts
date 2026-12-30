import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remend from 'remend';
import type { Root, PhrasingContent } from 'mdast';
import { remarkPendingImages } from '../src/streaming-images.ts';

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkPendingImages);
function paragraph(source: string): PhrasingContent[] {
  const repaired = remend(source);
  const tree = parser.runSync(parser.parse(repaired), repaired) as Root;
  const last = tree.children.at(-1);
  assert.equal(last?.type, 'paragraph');
  return last!.type === 'paragraph' ? last!.children : [];
}
const pending = 'streamdown:incomplete-image';

test('each streamed prefix of an inline image stays a placeholder until its complete destination', () => {
  for (const [reference, url] of [
    ['![Plot](./plot.png)', './plot.png'],
    ['![Plot](./plot(1).png)', './plot(1).png'],
    ['![Plot](<./plot (1).png>)', './plot (1).png'],
    ['![Plot](https://example.test/plot(1).png)', 'https://example.test/plot(1).png'],
    ['![Plot](./plot.png "title (1)")', './plot.png'],
  ]) {
    for (let i = 2; i < reference.length; i++) {
      const prefix = reference.slice(0, i);
      const nodes = paragraph('Intro ' + prefix);
      assert.equal(nodes[0]?.type, 'text', prefix);
      assert.equal(nodes[0].type === 'text' && nodes[0].value, 'Intro ', prefix);
      assert.equal(nodes.length, 2, prefix);
      assert.equal(nodes[1]?.type, 'image', prefix);
      assert.equal(nodes[1].type === 'image' && nodes[1].url, pending, prefix);
    }
    const nodes = paragraph(reference);
    assert.equal(nodes[0]?.type, 'image');
    assert.equal(nodes[0].type === 'image' && nodes[0].url, url);
  }
});

test('preserves complete images, escaped syntax, inline code, and ordinary text', () => {
  const complete = paragraph('![One](./one.png) ![Two]');
  assert.deepEqual(complete.map(node => node.type === 'image' ? node.url : node.type), ['./one.png', 'text', pending]);
  for (const literal of ['\\![Example]', '`![Example]`', '![Example] is literal text', '[ordinary label]']) {
    assert(!paragraph(literal).some(node => node.type === 'image'), literal);
  }
  const source = '```md\n![Example]';
  const tree = parser.runSync(parser.parse(remend(source)), remend(source)) as Root;
  assert.equal(tree.children[0]?.type, 'code');
});
