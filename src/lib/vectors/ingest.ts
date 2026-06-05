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
import { chunkText, htmlToText, markdownToText, type Chunk } from './chunker.js';
import {
  deleteDocument,
  putDocument,
  type VectorMetadata,
  type VectorRow,
} from './store.js';
import { extractDocxText, extractPdfText } from './extractors.js';
import { logger } from '../../observability/logger.js';

export type IngestFormat = 'text' | 'markdown' | 'html' | 'pdf' | 'docx';

export interface IngestRequest {
  /** Logical corpus partition, e.g. "default", "agent:ops". */
  scope?: string;
  /** Optional explicit id; defaults to a fresh UUID. Pass to update an existing doc. */
  docId?: string;
  /** Display title surfaced in citations. */
  docTitle?: string;
  /** Where the doc came from (URL, filename, s3 key). */
  source?: string;
  /** Raw input text for text/markdown/html formats. */
  content?: string;
  /** Base64-encoded bytes for pdf/docx formats. */
  contentBase64?: string;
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

/**
 * Pipeline progress event, surfaced over SSE so the UI can show the ingest
 * stages transparently: extract -> chunk -> embed (with done/total) -> index.
 * The terminal `done`/`error` events are emitted by the HTTP layer from the
 * result, not here.
 */
export interface IngestProgress {
  stage: 'extract' | 'chunk' | 'embed' | 'index';
  chunks?: number;
  done?: number;
  total?: number;
}

export async function ingestDocument(
  req: IngestRequest,
  onProgress?: (ev: IngestProgress) => void,
): Promise<IngestResult> {
  const docId = (req.docId ?? randomUUID()).replace(/[^A-Za-z0-9._-]/g, '_');
  const scope = (req.scope ?? 'default').replace(/[^A-Za-z0-9_-]/g, '_');
  const format = req.format ?? detectFormat(req.source);
  onProgress?.({ stage: 'extract' });
  let text: string;
  // For PDFs we keep the per-page text so chunks can be tagged with a page
  // number for citations. Other formats have no pages.
  let pdfPages: { num: number; text: string }[] | undefined;
  if (format === 'pdf') {
    if (!req.contentBase64) {
      throw new Error('contentBase64 required for pdf ingest');
    }
    const out = await extractPdfText(Buffer.from(req.contentBase64, 'base64'));
    text = out.text;
    pdfPages = out.pageTexts;
  } else if (format === 'docx') {
    if (!req.contentBase64) {
      throw new Error('contentBase64 required for docx ingest');
    }
    const out = await extractDocxText(Buffer.from(req.contentBase64, 'base64'));
    text = out.text;
  } else if (format === 'markdown') {
    text = markdownToText(req.content ?? '');
  } else if (format === 'html') {
    text = htmlToText(req.content ?? '');
  } else {
    text = req.content ?? '';
  }
  // PDFs: chunk each page on its own and tag the page number, so a retrieved
  // passage cites the exact source page. Everything else is one text body.
  type PagedChunk = Chunk & { page?: number };
  let chunks: PagedChunk[];
  if (pdfPages && pdfPages.length > 0) {
    chunks = [];
    let order = 0;
    let offset = 0;
    for (const pg of pdfPages) {
      for (const c of chunkText(pg.text)) {
        chunks.push({ text: c.text, index: order++, start: offset + c.start, end: offset + c.end, page: pg.num });
      }
      offset += pg.text.length;
    }
  } else {
    chunks = chunkText(text);
  }
  onProgress?.({ stage: 'chunk', chunks: chunks.length });
  if (chunks.length === 0) {
    return {
      docId,
      scope,
      chunks: 0,
      uploadedAt: new Date().toISOString(),
    };
  }
  const embeddings = await embedMany(
    chunks.map((c) => c.text),
    (done, total) => onProgress?.({ stage: 'embed', done, total }),
  );
  onProgress?.({ stage: 'index', chunks: chunks.length });
  const uploadedAt = new Date().toISOString();
  const rows: VectorRow[] = chunks.map((c, i) => {
    const metadata: VectorMetadata = {
      docId,
      scope,
      chunkIndex: c.index,
      start: c.start,
      end: c.end,
      uploadedAt,
      ...(c.page ? { page: c.page } : {}),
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
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.docx')) return 'docx';
  return 'text';
}
