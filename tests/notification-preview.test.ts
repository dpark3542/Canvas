import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notificationPreview } from '../server/notification-preview.ts';

test('notification previews show short assistant prose, not rendered widgets or raw markup', () => {
  assert.equal(notificationPreview(
    '# Fixed the **build.**\n\n' +
    '```shell\nprivate log output\n```\n' +
    'See [the patch](https://example.test/patch) for `x_y_z`.',
  ), 'Fixed the build. See the patch for x_y_z.');
  assert.equal(notificationPreview('```python\nprint(1)'), undefined);
  assert.equal(notificationPreview('🧩'.repeat(200)), '🧩'.repeat(179) + '…');
});
