/** Access-authenticated image handoffs. No signed URL or image bytes enter SQL. */
import { parseIssueId, parseRequestId, PolylinedbError } from '../records/index.ts';
import { d1Executor, type D1DatabaseLike } from './d1.ts';
import { signImagePut } from './image-sign.ts';
import { matchesImage } from './image-format.ts';

export type ImageEnvironment = {
  DB: D1DatabaseLike;
  IMAGES?: {
    get(key: string): Promise<null | { size: number; body: ReadableStream; arrayBuffer(): Promise<ArrayBuffer> }>;
    put(key: string, bytes: ArrayBuffer, options: { httpMetadata: { contentType: string } }): Promise<unknown>;
  };
  IMAGE_ACCOUNT?: string;
  IMAGE_BUCKET?: string;
  IMAGE_ACCESS_KEY_ID?: string;
  IMAGE_SECRET_ACCESS_KEY?: string;
};

const maxBytes = 2 * 1024 * 1024;
const issue_id = { type: 'string', description: 'Issue ID' };
const id = { type: 'string', format: 'uuid' };
function tool(name: string, description: string, properties: Record<string,unknown>, required: string[], readOnlyHint: boolean) {
  return { name, description, inputSchema: {type:'object', properties, required, additionalProperties:false},
    annotations: {readOnlyHint, destructiveHint:false, idempotentHint:name!=='image_reserve', openWorldHint:true} };
}
const reads = [
  tool('image_list','List confirmed images on an issue, including comment attachments.',{issue_id},['issue_id'],true),
  tool('image_get','Read a confirmed image as MCP image content.',{id},['id'],true),
];
const writes = [
  tool('image_reserve','Reserve a PNG or passive SVG. PUT bytes with the exact Content-Type within five minutes. Keep the URL private. Then call image_complete.',{
    issue_id, comment_id:id, mime:{enum:['image/png','image/svg+xml']},
    size:{type:'integer',minimum:1,maximum:maxBytes},sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},
  },['issue_id','mime','size','sha256'],false),
  tool('image_complete','Verify a reserved image and attach it once. Only the reserving actor can complete it.',{id},['id'],false),
];
export function imageTools(env: ImageEnvironment, write: boolean) {
  if (!env.IMAGES) return [];
  return write && env.IMAGE_ACCOUNT && env.IMAGE_BUCKET && env.IMAGE_ACCESS_KEY_ID && env.IMAGE_SECRET_ACCESS_KEY
    ? [...reads,...writes] : reads;
}

const invalid = (): never => { throw new PolylinedbError('invalid_input','Invalid image arguments.'); };
const missing = (): never => { throw new PolylinedbError('not_found','Image or attachment target not found.',404); };
function parse(value: unknown, parser: (input:unknown)=>string) {
  try { return parser(value); } catch { return invalid(); }
}
function unavailable(): never { throw new PolylinedbError('image_unavailable','Image storage unavailable.',503); }
type Attachment = { id:string; mime:string; size:number; comment_id:string|null };
export async function issueImages(env: ImageEnvironment, issue: string): Promise<Attachment[]> {
  const [result] = await d1Executor(env.DB).batch([{
    sql:'SELECT id,mime,size,comment_id FROM issue_images WHERE issue_id=? AND ready_at IS NOT NULL ORDER BY ready_at,id',
    params:[issue],
  }]);
  return result.rows.map(r=>({id:String(r.id),mime:String(r.mime),size:Number(r.size),comment_id:r.comment_id===null?null:String(r.comment_id)}));
}

async function reserve(env: ImageEnvironment, actor: string, args: Record<string,unknown>) {
  const issue = parse(args.issue_id,parseIssueId);
  const comment = args.comment_id === undefined ? null : parse(args.comment_id,parseRequestId);
  const { mime, size, sha256 } = args;
  if ((mime !== 'image/png' && mime !== 'image/svg+xml') || typeof size !== 'number' ||
      !Number.isInteger(size) || size < 1 || size > maxBytes || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) return invalid();
  const id = crypto.randomUUID();
  const now = Date.now();
  const expires = Math.floor(now/1000)*1000 + 300000;
  const url = await signImagePut({account:env.IMAGE_ACCOUNT!,bucket:env.IMAGE_BUCKET!,
    accessKey:env.IMAGE_ACCESS_KEY_ID!,secretKey:env.IMAGE_SECRET_ACCESS_KEY!},'incoming/'+id,mime,now);
  const [result] = await d1Executor(env.DB).batch([{
    sql:`INSERT INTO issue_images(id,issue_id,comment_id,mime,size,sha256,actor,reserved_at,expires_at)
      SELECT ?,id,?,?,?,?,?,?,? FROM issues WHERE id=? AND instr(labels_json,'"my-task"')=0
      AND (? IS NULL OR EXISTS(SELECT 1 FROM comments WHERE id=? AND issue_id=issues.id)) RETURNING id`,
    params:[id,comment,mime,size,sha256,actor,now,expires,issue,comment,comment],
  }]);
  if (!result.rows.length) return missing();
  return {id,put_url:url,content_type:mime,expires_at:expires};
}

async function checkedBytes(env: ImageEnvironment, key: string, row: Record<string,unknown>) {
  const object = await env.IMAGES!.get(key);
  if (!object) return missing();
  const mismatch = (): never => { throw new PolylinedbError('image_mismatch','Image size, digest or format does not match the reservation.',409); };
  if (object.size !== row.size || object.size > maxBytes) {
    await object.body.cancel();
    return mismatch();
  }
  const data = await object.arrayBuffer();
  if (data.byteLength !== row.size) return mismatch();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',data));
  const hex = Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
  if (hex !== row.sha256 || !matchesImage(new Uint8Array(data),String(row.mime))) return mismatch();
  return data;
}

async function complete(env: ImageEnvironment, actor: string, id: string) {
  const db = d1Executor(env.DB);
  const [reservation] = await db.batch([{sql:'SELECT * FROM issue_images WHERE id=? AND actor=?',params:[id,actor]}]);
  const row = reservation.rows[0];
  if (!row) return missing();
  if (row.ready_at === null) {
    const expired = (): never => { throw new PolylinedbError('image_expired','Image reservation expired.',410); };
    if (Date.now() >= Number(row.expires_at)) return expired();
    const bytes = await checkedBytes(env,'incoming/'+id,row);
    // Never re-read the mutable upload slot. Concurrent completions can
    // only write the same verified bytes to the permanent key.
    if (Date.now() >= Number(row.expires_at)) return expired();
    await env.IMAGES!.put('ready/'+id,bytes,{httpMetadata:{contentType:String(row.mime)}});
    const [updated] = await db.batch([{
      sql:'UPDATE issue_images SET ready_at=coalesce(ready_at,?) WHERE id=? AND actor=? RETURNING ready_at',
      params:[Date.now(),id,actor],
    }]);
    if (!updated.rows.length) return missing();
  }
  return {id,issue_id:row.issue_id,comment_id:row.comment_id,mime:row.mime,size:row.size};
}

async function read(env: ImageEnvironment, id: string) {
  const [result] = await d1Executor(env.DB).batch([{
    sql:'SELECT mime,size,sha256 FROM issue_images WHERE id=? AND ready_at IS NOT NULL',params:[id],
  }]);
  const row = result.rows[0];
  if (!row) return missing();
  return { mime:String(row.mime), data:await checkedBytes(env,'ready/'+id,row) };
}

export async function imageCall(env: ImageEnvironment, actor: string, name: string, args: Record<string,unknown>) {
  try {
    const schema = [...reads,...writes].find(t=>t.name===name)?.inputSchema;
    if (!schema || !env.IMAGES || Object.keys(args).some(k=>!Object.hasOwn(schema.properties,k))) return invalid();
    if (name === 'image_get') {
      const {mime,data} = await read(env,parse(args.id,parseRequestId));
      const bytes = new Uint8Array(data);
      let binary = '';
      for (let i=0;i<bytes.length;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
      return {content:[{type:'image',mimeType:mime,data:btoa(binary)}],isError:false};
    }
    const output = name === 'image_reserve' ? await reserve(env,actor,args)
      : name === 'image_complete' ? await complete(env,actor,parse(args.id,parseRequestId))
      : {images:await issueImages(env,parse(args.issue_id,parseIssueId))};
    return {content:[{type:'text',text:JSON.stringify(output)}],structuredContent:output,isError:false};
  } catch (error) {
    if (error instanceof PolylinedbError) throw error;
    return unavailable();
  }
}

export async function imageResponse(env: ImageEnvironment, id: string) {
  try {
    const {mime,data} = await read(env,parse(id,parseRequestId));
    return new Response(data,{headers:{
      'content-type':mime,'cache-control':'private, no-store','x-content-type-options':'nosniff',
      'content-security-policy':"default-src 'none'; sandbox; frame-ancestors 'none'",
      'cross-origin-resource-policy':'same-origin','referrer-policy':'no-referrer',
    }});
  } catch (error) {
    if (error instanceof PolylinedbError) throw error;
    return unavailable();
  }
}
