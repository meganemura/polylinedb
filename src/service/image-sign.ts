/** R2 S3 query authentication for a single incoming image. */
export type ImageSigning = { account: string; bucket: string; accessKey: string; secretKey: string };

const encoder = new TextEncoder();
const algorithm = 'AWS4-HMAC-SHA256';
const signedHeaders = 'content-type;host';

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function hmac(key: BufferSource, value: string): Promise<ArrayBuffer> {
  const imported = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', imported, encoder.encode(value));
}

export async function signImagePut(settings: ImageSigning, key: string, mime: string, now: number): Promise<string> {
  const { account, bucket, accessKey, secretKey } = settings;
  if (typeof account !== 'string' || !/^[a-f0-9]{32}$/.test(account)
    || typeof bucket !== 'string' || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)
    || typeof accessKey !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(accessKey)
    || typeof secretKey !== 'string' || !secretKey || /\s/.test(secretKey)
    || !/^incoming\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key)
    || !/^image\/[a-z0-9][a-z0-9.+-]*$/.test(mime)) throw new Error('Invalid image signing parameters');

  const timestamp = new Date(now).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = timestamp.slice(0, 8);
  const scope = `${day}/auto/s3/aws4_request`;
  const host = `${account}.r2.cloudflarestorage.com`;
  // Both path components are restricted to unreserved characters and the incoming/ separator.
  const path = `/${bucket}/${key}`;
  const query = new URLSearchParams({
    'X-Amz-Algorithm': algorithm,
    'X-Amz-Credential': `${accessKey}/${scope}`,
    'X-Amz-Date': timestamp,
    'X-Amz-Expires': '300',
    'X-Amz-SignedHeaders': signedHeaders,
  }).toString();
  const request = [
    'PUT', path, query, `content-type:${mime}\nhost:${host}\n`, signedHeaders, 'UNSIGNED-PAYLOAD',
  ].join('\n');
  const digest = hex(await crypto.subtle.digest('SHA-256', encoder.encode(request)));
  const dateKey = await hmac(encoder.encode(`AWS4${secretKey}`), day);
  const regionKey = await hmac(dateKey, 'auto');
  const serviceKey = await hmac(regionKey, 's3');
  const signingKey = await hmac(serviceKey, 'aws4_request');
  const signature = hex(await hmac(signingKey, [algorithm, timestamp, scope, digest].join('\n')));
  return `https://${host}${path}?${query}&X-Amz-Signature=${signature}`;
}
