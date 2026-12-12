import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

export function checkpointPath(directory: string, threadId: string, turnId: string) {
  return resolve(directory, createHash('sha256').update(JSON.stringify([threadId, turnId])).digest('hex'));
}
