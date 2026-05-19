/**
 * Vector-search tools. Replaces the s3_vectors_search stub.
 *
 * Two tools:
 *   s3_vectors_search   — semantic retrieval, returns top passages with
 *                          citations and similarity scores.
 *   ingest_document     — admin tool exposed for the model to file new
 *                          notes the user dictates ("remember this whole
 *                          spec"). Most ingest still happens via the
 *                          dashboard /api/ingest endpoint.
 */

import type { Tool as BedrockTool } from '@aws-sdk/client-bedrock-runtime';
import { tools } from './registry.js';
import { embedOne } from '../vectors/embedder.js';
import { search } from '../vectors/store.js';
import { ingestDocument } from '../vectors/ingest.js';

function spec(name: string, description: string, schema: unknown): BedrockTool {
  return {
    toolSpec: {
      name,
      description,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      inputSchema: { json: schema as any },
    },
  };
}

// Replace the stubbed entry with the real implementation. The registry
// lets us re-register; the most recent call wins.
tools.register('s3_vectors_search', {
  spec: spec(
    's3_vectors_search',
    'Semantic search across documents the user has ingested. Returns top-K passages ordered by cosine similarity, each with a citation (doc title, source, chunk index). Use when the user asks about something specific they may have uploaded earlier, or when their question references a previously-shared document.',
    {
      type: 'object',
      required: ['query'],
      properties: {
        query: {
          type: 'string',
          description: 'The natural-language query to search for.',
        },
        top_k: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: 'Maximum number of passages to return. Defaults to 5.',
        },
        scope: {
          type: 'string',
          description:
            'Optional corpus scope. Defaults to "default". Use "agent:<id>" to query an agent-specific corpus.',
        },
        tag_filter: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional tag allowlist; only chunks with at least one matching tag are returned.',
        },
        min_score: {
          type: 'number',
          description: 'Minimum cosine score to surface. Defaults to 0.2.',
        },
      },
    },
  ),
  async invoke(args) {
    const query = String(args.query ?? '').trim();
    if (!query) return { text: 'query is required', isError: true };
    const topK = Number.isFinite(args.top_k) ? Number(args.top_k) : 5;
    const scope = typeof args.scope === 'string' && args.scope ? args.scope : 'default';
    const tagFilter = Array.isArray(args.tag_filter)
      ? (args.tag_filter as string[])
      : undefined;
    const scoreFloor = Number.isFinite(args.min_score) ? Number(args.min_score) : 0.2;

    let queryEmbedding: number[];
    try {
      queryEmbedding = await embedOne(query);
    } catch (err) {
      return {
        text: `Embedding failed: ${(err as Error).message}`,
        isError: true,
      };
    }
    const hits = await search({
      scope,
      queryEmbedding,
      topK,
      ...(tagFilter && tagFilter.length > 0 ? { tagFilter } : {}),
      scoreFloor,
    });
    if (hits.length === 0) {
      return {
        text: `No relevant passages in scope '${scope}' (try a broader phrasing or ingest more docs).`,
      };
    }
    const lines = hits.map((h, idx) => {
      const m = h.row.metadata;
      const cite = m.docTitle ?? m.source ?? m.docId;
      return `[${idx + 1}] (${h.score.toFixed(3)}) ${cite} #${m.chunkIndex}\n${h.row.text.trim()}`;
    });
    return {
      text: `${hits.length} passages from '${scope}':\n\n${lines.join('\n\n')}`,
    };
  },
});

tools.register('ingest_document', {
  spec: spec(
    'ingest_document',
    'Add a document to the long-term vector index so future search_vectors queries can find it. Use sparingly — the dashboard /api/ingest is the preferred path. Trigger this when the user explicitly says "save this document" or "remember this whole thing".',
    {
      type: 'object',
      required: ['content'],
      properties: {
        content: {
          type: 'string',
          description: 'The document body. Plain text, markdown, or HTML.',
        },
        format: {
          type: 'string',
          enum: ['text', 'markdown', 'html', 'pdf', 'docx'],
          description: 'Format hint. Auto-detected from source filename otherwise. pdf/docx require contentBase64 instead of content.',
        },
        doc_title: {
          type: 'string',
          description: 'Human-readable title for citations.',
        },
        source: {
          type: 'string',
          description: 'Provenance string (URL, filename, etc.).',
        },
        scope: {
          type: 'string',
          description: 'Corpus partition. Defaults to "default".',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional tags for filtering at retrieval time.',
        },
      },
    },
  ),
  async invoke(args) {
    const content = String(args.content ?? '').trim();
    if (!content) return { text: 'content is required', isError: true };
    const result = await ingestDocument({
      content,
      ...(typeof args.format === 'string' && args.format
        ? { format: args.format as 'text' | 'markdown' | 'html' }
        : {}),
      ...(typeof args.doc_title === 'string' && args.doc_title
        ? { docTitle: args.doc_title }
        : {}),
      ...(typeof args.source === 'string' && args.source
        ? { source: args.source }
        : {}),
      ...(typeof args.scope === 'string' && args.scope ? { scope: args.scope } : {}),
      ...(Array.isArray(args.tags) ? { tags: args.tags as string[] } : {}),
    });
    return {
      text: `Ingested ${result.chunks} chunks as doc ${result.docId} in scope '${result.scope}'.`,
    };
  },
});
