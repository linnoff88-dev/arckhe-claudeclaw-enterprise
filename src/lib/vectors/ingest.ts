/**
 * Ingest pipeline: raw text → chunks → embeddings → S3 vector index.
 *
 * Supported input formats (auto-detected by extension or explicit hint):
 *   .txt   plain text
 *   .md    markdown (stripped to text first)
 *   .html  HTML (tags removed)
 *
 * PDF / DOCX are deliberately out of scope here; for those, the user
 * uploads via Telegram or Slack and the multimodal Bedrock path handles
 * extraction inline. Wiring a heavyweight PDF parser into the Fargate
 * task wasn't worth the deploy complexity for v1.
 */

import { randomUUID } from 'node:crypto';
import { embedMany } from './embedder.js';
import { chunkText, htmlToText, markdownToText } from './chunker.js';
import {
  deleteDocument,
  putDocument,
  type VectorMetadata,
  type VectorRow,
} from './store.js';
import { logger } from '../../observability/logger.js';

export type IngestFormat = 'text' | 'markdown' | 'html';

export interface IngestRequest {
  /** Logical corpus partition, e.g. "default", "agent:ops". */
  scope?: string;
  /** Optional explicit id; defaults to a fresh UUID. Pass to update an existing doc. */
  docId?: string;
  /** Display title surfaced in citations. */
  docTitle?: string;
  /** Where the doc came from (URL, filename, s3 key). */
  source?: string;
  /** Raw input text. */
  content: string;
  /** Override the auto-detected format. */
  format?: IngestFormat;
  /** Tags for retrieval-time filtering. */
  tags?: string[];
}

export interface IngestResult {
  docId: string;
  scope: string;
  chunks: number;
  uploadedAt: string;
}

export async function ingestDocument(req: IngestRequest): Promise<IngestResult> {
  const docId = (req.docId ?? randomUUID()).replace(/[^A-Za-z0-9._-]/g, '_');
  const scope = (req.scope ?? 'default').replace(/[^A-Za-z0-9_-]/g, '_');
  const format = req.format ?? detectFormat(req.source);
  const text =
    format === 'markdown'
      ? markdownToText(req.content)
      : format === 'html'
        ? htmlToText(req.content)
        : req.content;
  const chunks = chunkText(text);
  if (chunks.length === 0) {
    return {
      docId,
      scope,
      chunks: 0,
      uploadedAt: new Date().toISOString(),
    };
  }
  const embeddings = await embedMany(chunks.map((c) => c.text));
  const uploadedAt = new Date().toISOString();
  const rows: VectorRow[] = chunks.map((c, i) => {
    const metadata: VectorMetadata = {
      docId,
      scope,
      chunkIndex: c.index,
      start: c.start,
      end: c.end,
      uploadedAt,
      ...(req.docTitle ? { docTitle: req.docTitle } : {}),
      ...(req.source ? { source: req.source } : {}),
      ...(req.tags && req.tags.length > 0 ? { tags: req.tags } : {}),
    };
    return {
      chunkId: `${docId}:${i}`,
      text: c.text,
      embedding: embeddings[i],
      metadata,
    };
  });
  await putDocument(scope, docId, rows);
  logger.info(
    {
      docId,
      scope,
      chunks: rows.length,
      title: req.docTitle ?? null,
    },
    'vector ingest stored',
  );
  return { docId, scope, chunks: rows.length, uploadedAt };
}

export async function removeDocument(
  scope: string,
  docId: string,
): Promise<void> {
  await deleteDocument(scope, docId);
}

function detectFormat(source?: string): IngestFormat {
  if (!source) return 'text';
  const lower = source.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  return 'text';
}
