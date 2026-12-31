import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import test from 'node:test';
import { signImagePut } from '../src/service/image-sign.ts';

const settings = {
  account: '0123456789abcdef0123456789abcdef',
  bucket: 'example-images',
  accessKey: 'EXAMPLE',
  secretKey: 'example-secret',
};
const now = Date.parse('2026-03-01T01:02:03.456Z');
const key = 'incoming/00112233-4455-4677-8899-aabbccddeeff';

test('R2 PUT matches a fixed SigV4 request with a five-minute lifetime and signed content type', async () => {
  const host = '0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com';
  const canonical = [
    'PUT',
    '/example-images/incoming/00112233-4455-4677-8899-aabbccddeeff',
    'X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=EXAMPLE%2F20260301%2Fauto%2Fs3%2Faws4_request'
      + '&X-Amz-Date=20260301T010203Z&X-Amz-Expires=300&X-Amz-SignedHeaders=content-type%3Bhost',
    'content-type:image/png',
    'host:' + host,
    '',
    'content-type;host',
    'UNSIGNED-PAYLOAD',
  ];
  const digest = createHash('sha256').update(canonical.join('\n')).digest('hex');
  const scope = '20260301/auto/s3/aws4_request';
  let derived: Buffer = Buffer.from('AWS4example-secret');
  for (const part of scope.split('/')) derived = createHmac('sha256', derived).update(part).digest();
  const signature = createHmac('sha256', derived)
    .update('AWS4-HMAC-SHA256\n20260301T010203Z\n' + scope + '\n' + digest).digest('hex');
  const url = await signImagePut(settings, key, 'image/png', now);
  assert.equal(url, `https://${host}${canonical[1]}?${canonical[2]}&X-Amz-Signature=${signature}`);
  assert.notEqual(await signImagePut(settings, key, 'image/jpeg', now), url);
});

test('R2 PUT rejects malformed destinations, credentials, paths and header values', async () => {
  for (const patch of [{ account: 'example.com/' }, { bucket: '../other' }, { accessKey: 'bad/key' }, { secretKey: '' }]) {
    await assert.rejects(signImagePut({ ...settings, ...patch }, key, 'image/png', now), /^Error: Invalid image signing parameters$/);
  }
  for (const path of [key.replace('incoming/', 'published/'), key + '/../other', key + '?extra']) {
    await assert.rejects(signImagePut(settings, path, 'image/png', now), /Invalid image signing parameters/);
  }
  await assert.rejects(signImagePut(settings, key, 'image/png\r\nx-extra:value', now), /Invalid image signing parameters/);
});
