/**
 * S3-backed vector store.
 *
 * Layout: each ingested document becomes one JSONL object in the
 * vectors-staging bucket under `index/<scope>/<docId>.jsonl`. Each line
 * is `{ chunkId, text, embedding, metadata }`. Scopes provide cheap
 * per-tenant or per-corpus partitioning ("default", "agent:ops", etc).
 *
 * At query time we list objects in the scope, stream them, and compute
 * cosine similarity against the query embedding in memory. This is
 * O(N) but trivial up to ~100k chunks; swap to FAISS / OpenSearch when
 * corpora grow.
 */

import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { logger } from '../../observability/logger.js';
import { cosineSimilarity } from './embedder.js';
import { captureAwsClient } from '../observability/xray.js';

const region = process.env.AWS_REGION ?? 'us-east-1';
const BUCKET = process.env.VECTORS_BUCKET ?? '';

let _s3: S3Client | null = null;
function s3(): S3Client {
  if (!_s3) _s3 = captureAwsClient(new S3Client({ region }));
  return _s3;
}

export interface VectorRow {
  chunkId: string;
  text: string;
  embedding: number[];
  metadata: VectorMetadata;
}

export interface VectorMetadata {
  docId: string;
  docTitle?: string;
  source?: string;
  scope: string;
  chunkIndex: number;
  start: number;
  end: number;
  uploadedAt: string;
  /** Free-form tags for filtering at retrieval time. */
  tags?: string[];
}

export interface QueryHit {
  score: number;
  row: VectorRow;
}

export async function putDocument(
  scope: string,
  docId: string,
  rows: VectorRow[],
): Promise<void> {
  if (!BUCKET) throw new Error('VECTORS_BUCKET env var not set');
  const body = rows.map((r) => JSON.stringify(r)).join('\n');
  await s3().send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: keyFor(scope, docId),
      Body: body,
      ContentType: 'application/jsonl',
      Metadata: {
        scope,
        'doc-id': docId,
        chunks: String(rows.length),
        'uploaded-at': new Date().toISOString(),
      },
    }),
  );
}

export async function deleteDocument(
  scope: string,
  docId: string,
): Promise<void> {
  if (!BUCKET) throw new Error('VECTORS_BUCKET env var not set');
  await s3().send(
    new DeleteObjectCommand({
      Bucket: BUCKET,
      Key: keyFor(scope, docId),
    }),
  );
}

export async function listDocuments(scope: string): Promise<string[]> {
  if (!BUCKET) return [];
  const out = await s3().send(
    new ListObjectsV2Command({
      Bucket: BUCKET,
      Prefix: `index/${scope}/`,
    }),
  );
  return (out.Contents ?? [])
    .map((o) => o.Key ?? '')
    .filter(Boolean)
    .map((k) => k.replace(`index/${scope}/`, '').replace(/\.jsonl$/, ''));
}

export async function* iterateRows(
  scope: string,
): AsyncIterableIterator<VectorRow> {
  if (!BUCKET) return;
  let continuationToken: string | undefined;
  do {
    const list = await s3().send(
      new ListObjectsV2Command({
        Bucket: BUCKET,
        Prefix: `index/${scope}/`,
        ContinuationToken: continuationToken,
      }),
    );
    for (const obj of list.Contents ?? []) {
      if (!obj.Key) continue;
      const resp = await s3().send(
        new GetObjectCommand({ Bucket: BUCKET, Key: obj.Key }),
      );
      const body = await resp.Body?.transformToString();
      if (!body) continue;
      for (const line of body.split('\n')) {
        if (!line.trim()) continue;
        try {
          yield JSON.parse(line) as VectorRow;
        } catch (err) {
          logger.warn(
            {
              key: obj.Key,
              errMessage: err instanceof Error ? err.message : String(err),
            },
            'vector row parse failed; skipping',
          );
        }
      }
    }
    continuationToken = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (continuationToken);
}

export async function search(args: {
  scope: string;
  queryEmbedding: number[];
  topK?: number;
  tagFilter?: string[];
  scoreFloor?: number;
}): Promise<QueryHit[]> {
  const topK = Math.max(1, Math.min(50, args.topK ?? 5));
  const heap: QueryHit[] = [];
  const floor = args.scoreFloor ?? 0;
  for await (const row of iterateRows(args.scope)) {
    if (args.tagFilter && args.tagFilter.length > 0) {
      const tags = row.metadata.tags ?? [];
      if (!args.tagFilter.some((t) => tags.includes(t))) continue;
    }
    const score = cosineSimilarity(args.queryEmbedding, row.embedding);
    if (score < floor) continue;
    if (heap.length < topK) {
      heap.push({ score, row });
      heap.sort((a, b) => a.score - b.score);
    } else if (heap[0].score < score) {
      heap[0] = { score, row };
      heap.sort((a, b) => a.score - b.score);
    }
  }
  return heap.sort((a, b) => b.score - a.score);
}

function keyFor(scope: string, docId: string): string {
  const safeScope = scope.replace(/[^A-Za-z0-9_-]/g, '_');
  const safeDoc = docId.replace(/[^A-Za-z0-9._-]/g, '_');
  return `index/${safeScope}/${safeDoc}.jsonl`;
}
