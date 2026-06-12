/**
 * Surface-agnostic chat media pipeline.
 *
 * Every chat surface (Telegram, Slack, dashboard chat) downloads its file its
 * own way, then hands the bytes here. One pipeline = parity by construction
 * (CLAUDE.md "chat surface parity" rule):
 *
 *   1. store raw bytes to s3://RAW_BUCKET/<surface>/<chat>/<date>/<file>
 *   2. classify (image magic bytes / doc extension)
 *   3. image -> inline image AttachmentBlock; pdf <=20MB -> document block
 *   4. voice/audio -> Amazon Transcribe -> transcript text
 *   5. documents (pdf/docx/pptx/txt/md/csv) -> knowledge-base auto-ingest
 *      (see chat-kb-ingest.ts) so the file is queryable from every surface
 *
 * Extracted from src/adapters/telegram/media.ts, which now only does the
 * Telegram-specific download and delegates here.
 */

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { writeAudit } from '../audit/audit-writer.js';
import { logger, truncateForLog } from '../../observability/logger.js';
import { isKillSwitchActive } from '../state/kill-switches-repo.js';
import {
  transcribeAudio,
  type TranscribeMimeType,
} from '../transcribe/transcriber.js';
import { captureAwsClient } from '../observability/xray.js';
import type { AttachmentBlock } from '../../agent/agent-loop.js';
import {
  ingestChatMedia,
  ingestFormatFor,
  type ChatSurface,
  type ChatKbIngestResult,
} from './chat-kb-ingest.js';

export type { ChatSurface } from './chat-kb-ingest.js';
export { buildKbConfirmation } from './chat-kb-ingest.js';

const region = process.env.AWS_REGION ?? 'us-east-1';
const RAW_BUCKET = process.env.RAW_BUCKET ?? '';
const MAX_INLINE_BYTES = 20 * 1024 * 1024; // 20MB Bedrock cap

let _s3: S3Client | null = null;
function s3(): S3Client {
  if (!_s3) _s3 = captureAwsClient(new S3Client({ region }));
  return _s3;
}

export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp';
export type DocFormat = 'pdf' | 'txt' | 'md' | 'csv' | 'docx' | 'pptx';
export type MediaKind = 'photo' | 'voice' | 'audio' | 'document' | 'video';
export type MediaStage = 'storing' | 'transcribing' | 'extracting_frames' | 'indexing';

export interface RawMediaInput {
  surface: ChatSurface;
  /** Bot / owning agent — S3 metadata + audit attribution. */
  agentId: string;
  /** Picked target agent — resolves the KB ingest scope. */
  targetAgentId: string;
  chatId: string;
  kind: MediaKind;
  fileName?: string;
  mimeType?: string;
  /** Raw bytes, already downloaded by the surface adapter. */
  bytes: Buffer;
  /** Pre-staged S3 key (dashboard presigned uploads) — skips the raw put. */
  s3Key?: string;
  /** Pre-staged objects live in a different bucket (vectors staging). */
  s3Bucket?: string;
}

export interface ProcessedMedia {
  s3Url: string;
  s3Key: string;
  byteLength: number;
  /** Inline multimodal blocks for the agent turn (images / pdf). */
  blocks: AttachmentBlock[];
  /** Transcribed text when voice/audio went through Transcribe. */
  transcript?: string;
  transcriptKind?: 'audio' | 'video';
  /**
   * Non-empty => the adapter should ack with this text and stop the turn
   * (nothing analyzable). Empty => proceed to the agent loop.
   */
  ackText: string;
  /** Set when the file was auto-ingested into the knowledge base. */
  kb?: ChatKbIngestResult | null;
  kind: MediaKind;
  imageFormat?: ImageFormat;
  docFormat?: DocFormat;
}

export async function processMedia(
  input: RawMediaInput,
  onStage?: (stage: MediaStage) => void,
): Promise<ProcessedMedia> {
  const killed = await isKillSwitchActive('media_upload_disabled');
  if (killed.active) {
    logger.warn(
      { surface: input.surface, chatId: input.chatId, reason: killed.reason },
      'media_upload_disabled kill switch active; refusing to process media',
    );
    return {
      s3Url: '',
      s3Key: '',
      byteLength: 0,
      blocks: [],
      kind: input.kind,
      ackText:
        "Media uploads are temporarily disabled. Type your question and I'll answer.",
    };
  }

  const bytes = input.bytes;
  const baseName = input.fileName ?? `${input.kind}.bin`;
  const safeName = baseName.replace(/[^A-Za-z0-9._-]/g, '_');

  // 1. store raw (skip when the surface already staged the object in S3)
  let s3Key = input.s3Key ?? '';
  let s3Url: string;
  if (input.s3Key) {
    s3Url = `s3://${input.s3Bucket ?? RAW_BUCKET}/${input.s3Key}`;
  } else {
    safeStage(onStage, 'storing');
    const now = new Date();
    const dayPath = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${String(now.getUTCDate()).padStart(2, '0')}`;
    s3Key = `${input.surface}/${input.chatId}/${dayPath}/${Date.now()}-${safeName}`;
    if (RAW_BUCKET) {
      try {
        await s3().send(
          new PutObjectCommand({
            Bucket: RAW_BUCKET,
            Key: s3Key,
            Body: bytes,
            ContentType: input.mimeType ?? guessContentType(safeName, input.kind),
            Metadata: {
              'agent-id': input.agentId,
              'chat-id': input.chatId,
              kind: input.kind,
            },
          }),
        );
      } catch (err) {
        logger.warn(
          { errMessage: err instanceof Error ? err.message : String(err), s3Key },
          's3 raw upload failed',
        );
      }
    }
    s3Url = RAW_BUCKET ? `s3://${RAW_BUCKET}/${s3Key}` : `local://${s3Key}`;
  }

  // 2. classify
  const imageFormat = recognizeImage(input.kind, input.mimeType, safeName, bytes);
  const docFormat = recognizeDoc(input.mimeType, safeName);
  const inline = bytes.length <= MAX_INLINE_BYTES;

  const blocks: AttachmentBlock[] = [];
  if (imageFormat && inline) {
    blocks.push({ kind: 'image', format: imageFormat, bytes });
  } else if (docFormat === 'pdf' && inline) {
    blocks.push({ kind: 'document', format: 'pdf', name: safeName || 'attachment.pdf', bytes });
  }

  // 3. voice/audio -> Transcribe (needs the object in S3)
  let transcript: string | undefined;
  let transcriptKind: 'audio' | 'video' | undefined;
  if (
    (input.kind === 'voice' || input.kind === 'audio') &&
    s3Url.startsWith('s3://') &&
    bytes.length <= MAX_INLINE_BYTES &&
    process.env.CCE_TRANSCRIBE_DISABLED !== '1'
  ) {
    safeStage(onStage, 'transcribing');
    try {
      const mime =
        input.mimeType ?? (input.kind === 'voice' ? 'audio/ogg' : 'audio/mpeg');
      const result = await transcribeAudio({
        s3Uri: s3Url,
        mimeType: mime as TranscribeMimeType,
        jobNameSuffix: `${input.agentId}-${input.chatId}`,
      });
      if (result.transcript) {
        transcript = result.transcript;
        transcriptKind = 'audio';
        logger.info(
          {
            surface: input.surface,
            chatId: input.chatId,
            jobName: result.jobName,
            language: result.languageCode,
            length: transcript.length,
          },
          'voice transcribed',
        );
      }
    } catch (err) {
      logger.warn(
        {
          surface: input.surface,
          chatId: input.chatId,
          errMessage: err instanceof Error ? err.message : String(err),
        },
        'transcribe failed; falling back to ack',
      );
    }
  }

  // 4. knowledge-base auto-ingest for document formats
  let kb: ChatKbIngestResult | null = null;
  if (input.kind === 'document' && ingestFormatFor(safeName)) {
    safeStage(onStage, 'indexing');
    kb = await ingestChatMedia({
      targetAgentId: input.targetAgentId,
      chatId: input.chatId,
      surface: input.surface,
      fileName: safeName,
      bytes,
      sourceS3Url: s3Url,
    });
  }

  const ackText = buildAck(input.kind, safeName, bytes.length, blocks.length > 0, !!transcript, kb);

  void writeAudit({
    action: 'media_upload',
    agentId: input.agentId,
    chatId: input.chatId,
    surface: input.surface,
    detail: {
      kind: input.kind,
      bytes: bytes.length,
      s3Url,
      analyzed: blocks.length > 0,
      ...(kb ? { kbDocId: kb.docId, kbScope: kb.scope, kbDeduped: kb.deduped } : {}),
    },
    result: 'ok',
  });
  logger.info(
    {
      surface: input.surface,
      agentId: input.agentId,
      chatId: input.chatId,
      kind: input.kind,
      bytes: bytes.length,
      s3Url: truncateForLog(s3Url, 120),
      analyzable: blocks.length > 0,
      kbIngested: !!kb && !kb.deduped,
    },
    'media stored',
  );

  return {
    s3Url,
    s3Key,
    byteLength: bytes.length,
    blocks,
    transcript,
    transcriptKind,
    ackText,
    kb,
    kind: input.kind,
    imageFormat,
    docFormat,
  };
}

function safeStage(onStage: ((s: MediaStage) => void) | undefined, stage: MediaStage): void {
  try {
    onStage?.(stage);
  } catch {
    /* stage UX must never break processing */
  }
}

function buildAck(
  kind: MediaKind,
  fileName: string,
  bytes: number,
  willAnalyze: boolean,
  hasTranscript: boolean,
  kb: ChatKbIngestResult | null,
): string {
  const kbSize = Math.round(bytes / 1024);
  if (kind === 'photo') {
    return willAnalyze ? '' : `got the photo (${kbSize} KB), stored.`;
  }
  if (kind === 'document') {
    if (willAnalyze) return '';
    if (kb) {
      // Not inline-analyzable (docx/pptx/txt/...) but it IS in the KB now —
      // tell the user the superpower they just gained instead of "stored".
      return kb.deduped
        ? `got ${fileName} (${kbSize} KB) — it's already in the knowledge base. Ask me anything about it.`
        : `got ${fileName} (${kbSize} KB) and indexed it into the knowledge base (${kb.chunks} chunk${kb.chunks === 1 ? '' : 's'}). Ask me anything about it — from Slack, Telegram, or the dashboard.`;
    }
    return `got the file ${fileName} (${kbSize} KB), stored. PDF analysis only for files under 20MB.`;
  }
  if (kind === 'voice' || kind === 'audio') {
    // When we got a transcript the caller flows it into the agent loop;
    // returning '' lets the handler swallow the ack and respond normally.
    if (hasTranscript) return '';
    return `got the ${kind} note (${kbSize} KB), stored. Couldn't transcribe it just now — type out the question and I'll answer.`;
  }
  if (kind === 'video') {
    // Video understanding lands in the next increment; until then store+ack.
    return `got the video (${kbSize} KB), stored. I can't watch videos yet — that's coming soon.`;
  }
  return `got the attachment, stored.`;
}

export function recognizeImage(
  kind: MediaKind,
  mimeType: string | undefined,
  fileName: string,
  bytes: Buffer,
): ImageFormat | undefined {
  if (kind !== 'photo') {
    // Could still be image-as-document
    if (mimeType?.startsWith('image/')) {
      const mt = mimeType.slice('image/'.length);
      if (mt === 'png' || mt === 'jpeg' || mt === 'jpg') return mt === 'jpg' ? 'jpeg' : (mt as ImageFormat);
      if (mt === 'gif' || mt === 'webp') return mt;
    }
    return undefined;
  }
  // Sniff magic bytes
  if (bytes.length >= 8) {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg';
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    )
      return 'png';
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'gif';
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    )
      return 'webp';
  }
  // Chat photos are usually JPEG; default
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.png')) return 'png';
  if (lower.endsWith('.gif')) return 'gif';
  if (lower.endsWith('.webp')) return 'webp';
  return 'jpeg';
}

export function recognizeDoc(
  mimeType: string | undefined,
  fileName: string,
): DocFormat | undefined {
  const mt = mimeType?.toLowerCase() ?? '';
  const fn = fileName.toLowerCase();
  if (mt === 'application/pdf' || fn.endsWith('.pdf')) return 'pdf';
  if (fn.endsWith('.docx')) return 'docx';
  if (fn.endsWith('.pptx')) return 'pptx';
  if (mt.startsWith('text/plain') || fn.endsWith('.txt')) return 'txt';
  if (mt.startsWith('text/markdown') || fn.endsWith('.md')) return 'md';
  if (mt.startsWith('text/csv') || fn.endsWith('.csv')) return 'csv';
  return undefined;
}

export function guessContentType(fileName: string, kind: MediaKind): string {
  if (kind === 'photo') return 'image/jpeg';
  if (kind === 'voice') return 'audio/ogg';
  if (kind === 'audio') return 'audio/mpeg';
  if (kind === 'video') return 'video/mp4';
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return 'application/octet-stream';
}
