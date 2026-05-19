/**
 * Telegram media downloader + S3 raw uploader + multimodal converter.
 *
 * Flow:
 *   1. getFile(file_id) -> file_path
 *   2. download from https://api.telegram.org/file/bot<TOKEN>/<file_path>
 *   3. upload to s3://RAW_BUCKET/telegram/<chat>/<date>/<file>
 *   4. for image/PDF: read bytes + base64 so Bedrock Converse can see them
 *
 * Multimodal: Sonnet 4.6 understands image content blocks (PNG/JPEG/WebP/GIF)
 * and document content blocks (PDF) inline as base64. Photos and PDFs go
 * through Bedrock; voice/audio/other docs just get acked + stored.
 *
 * Size cap: 20MB inline (Bedrock limit). Larger files are stored + acked
 * but not analyzed.
 */

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { writeAudit } from '../../lib/audit/audit-writer.js';
import { logger, truncateForLog } from '../../observability/logger.js';
import type { IncomingAttachment } from './types.js';
import { getBotToken } from './send.js';
import { isKillSwitchActive } from '../../lib/state/kill-switches-repo.js';
import { transcribeAudio, type TranscribeMimeType } from '../../lib/transcribe/transcriber.js';
import { captureAwsClient } from '../../lib/observability/xray.js';

const region = process.env.AWS_REGION ?? 'us-east-1';
const RAW_BUCKET = process.env.RAW_BUCKET ?? '';
const MAX_INLINE_BYTES = 20 * 1024 * 1024; // 20MB Bedrock cap

let _s3: S3Client | null = null;
function s3(): S3Client {
  if (!_s3) _s3 = captureAwsClient(new S3Client({ region }));
  return _s3;
}

export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp';
export type DocFormat = 'pdf' | 'txt' | 'md' | 'csv';

export interface MediaProcessed {
  s3Url: string;
  s3Key: string;
  bytes: number;
  /** base64 of contents, only set when within MAX_INLINE_BYTES + analyzable. */
  base64?: string;
  /** Image format if recognized. */
  imageFormat?: ImageFormat;
  /** Document format if recognized. */
  docFormat?: DocFormat;
  kind: IncomingAttachment['kind'];
  ackText: string;
  /** Transcribed text when voice/audio went through Transcribe. */
  transcript?: string;
}

interface TgFileResp {
  ok: boolean;
  result?: { file_id: string; file_path?: string; file_size?: number };
  description?: string;
}

export async function downloadAndStore(
  botAgentId: string,
  chatId: string,
  attachment: IncomingAttachment,
): Promise<MediaProcessed | null> {
  const killed = await isKillSwitchActive('media_upload_disabled');
  if (killed.active) {
    logger.warn(
      { botAgentId, chatId, reason: killed.reason },
      'media_upload_disabled kill switch active; refusing download',
    );
    return {
      s3Url: '',
      s3Key: '',
      bytes: 0,
      kind: attachment.kind,
      ackText:
        'Media uploads are temporarily disabled. Type your question and I\'ll answer.',
    };
  }
  const token = getBotToken(botAgentId);
  if (!token) {
    logger.warn({ botAgentId }, 'no token for media download');
    return null;
  }

  // 1. resolve file_path via getFile
  const metaResp = await fetch(
    `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(attachment.fileId)}`,
  );
  const meta = (await metaResp.json()) as TgFileResp;
  if (!meta.ok || !meta.result?.file_path) {
    logger.warn({ botAgentId, attachment, meta }, 'telegram getFile failed');
    return null;
  }
  const filePath = meta.result.file_path;

  // 2. download
  const dl = await fetch(
    `https://api.telegram.org/file/bot${token}/${filePath}`,
  );
  if (!dl.ok) {
    logger.warn({ status: dl.status, filePath }, 'telegram file download failed');
    return null;
  }
  const bytes = Buffer.from(await dl.arrayBuffer());

  // 3. upload to S3 raw
  const now = new Date();
  const dayPath = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${String(now.getUTCDate()).padStart(2, '0')}`;
  const baseName =
    attachment.fileName ?? filePath.split('/').pop() ?? `${attachment.kind}.bin`;
  const safeName = baseName.replace(/[^A-Za-z0-9._-]/g, '_');
  const s3Key = `telegram/${chatId}/${dayPath}/${Date.now()}-${safeName}`;
  if (RAW_BUCKET) {
    try {
      await s3().send(
        new PutObjectCommand({
          Bucket: RAW_BUCKET,
          Key: s3Key,
          Body: bytes,
          ContentType: attachment.mimeType ?? guessContentType(safeName, attachment.kind),
          Metadata: {
            'agent-id': botAgentId,
            'chat-id': chatId,
            kind: attachment.kind,
          },
        }),
      );
    } catch (err) {
      logger.warn(
        {
          errMessage: err instanceof Error ? err.message : String(err),
          s3Key,
        },
        's3 raw upload failed',
      );
    }
  }

  const s3Url = RAW_BUCKET ? `s3://${RAW_BUCKET}/${s3Key}` : `local://${s3Key}`;

  // 4. classify for multimodal
  const imageFormat = recognizeImage(attachment, safeName, bytes);
  const docFormat = recognizeDoc(attachment, safeName);
  const inline = bytes.length <= MAX_INLINE_BYTES;
  const base64 =
    inline && (imageFormat || docFormat === 'pdf') ? bytes.toString('base64') : undefined;

  // 4b. Voice / audio: try Amazon Transcribe so the model actually sees
  // what the user said. We only attempt this when the file is in S3
  // (Transcribe ingests via S3 URI) and the format is on our allowlist.
  let transcript: string | undefined;
  if (
    (attachment.kind === 'voice' || attachment.kind === 'audio') &&
    s3Url.startsWith('s3://') &&
    bytes.length <= MAX_INLINE_BYTES &&
    process.env.CCE_TRANSCRIBE_DISABLED !== '1'
  ) {
    try {
      const mime =
        attachment.mimeType ??
        (attachment.kind === 'voice' ? 'audio/ogg' : 'audio/mpeg');
      const result = await transcribeAudio({
        s3Uri: s3Url,
        mimeType: mime as TranscribeMimeType,
        jobNameSuffix: `${botAgentId}-${chatId}`,
      });
      if (result.transcript) {
        transcript = result.transcript;
        logger.info(
          {
            botAgentId,
            chatId,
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
          botAgentId,
          chatId,
          errMessage: err instanceof Error ? err.message : String(err),
        },
        'transcribe failed; falling back to ack',
      );
    }
  }

  const ackText = buildAck(
    attachment.kind,
    safeName,
    bytes.length,
    !!base64,
    !!transcript,
  );
  void writeAudit({
    action: 'media_upload',
    agentId: botAgentId,
    chatId,
    surface: 'telegram',
    detail: {
      kind: attachment.kind,
      bytes: bytes.length,
      s3Url,
      analyzed: !!base64,
    },
    result: 'ok',
  });
  logger.info(
    {
      botAgentId,
      chatId,
      kind: attachment.kind,
      bytes: bytes.length,
      s3Url: truncateForLog(s3Url, 120),
      analyzable: !!base64,
    },
    'media stored',
  );

  return {
    s3Url,
    s3Key,
    bytes: bytes.length,
    base64,
    imageFormat,
    docFormat,
    kind: attachment.kind,
    ackText,
    transcript,
  };
}

function buildAck(
  kind: IncomingAttachment['kind'],
  fileName: string,
  bytes: number,
  willAnalyze: boolean,
  hasTranscript: boolean,
): string {
  const kb = Math.round(bytes / 1024);
  if (kind === 'photo') {
    return willAnalyze ? '' : `got the photo (${kb} KB), stored.`;
  }
  if (kind === 'document') {
    return willAnalyze
      ? ''
      : `got the file ${fileName} (${kb} KB), stored. PDF analysis only for files under 20MB.`;
  }
  if (kind === 'voice' || kind === 'audio') {
    // When we got a transcript the caller flows it into the agent loop;
    // returning '' lets the handler swallow the ack and respond normally.
    if (hasTranscript) return '';
    return `got the ${kind} note (${kb} KB), stored. Couldn't transcribe it just now — type out the question and I'll answer.`;
  }
  return `got the attachment, stored.`;
}

function recognizeImage(
  att: IncomingAttachment,
  fileName: string,
  bytes: Buffer,
): ImageFormat | undefined {
  if (att.kind !== 'photo') {
    // Could still be image-as-document
    if (att.mimeType?.startsWith('image/')) {
      const mt = att.mimeType.slice('image/'.length);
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
  // Telegram photos are usually JPEG; default
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.png')) return 'png';
  if (lower.endsWith('.gif')) return 'gif';
  if (lower.endsWith('.webp')) return 'webp';
  return 'jpeg';
}

function recognizeDoc(
  att: IncomingAttachment,
  fileName: string,
): DocFormat | undefined {
  const mt = att.mimeType?.toLowerCase() ?? '';
  const fn = fileName.toLowerCase();
  if (mt === 'application/pdf' || fn.endsWith('.pdf')) return 'pdf';
  if (mt.startsWith('text/plain') || fn.endsWith('.txt')) return 'txt';
  if (mt.startsWith('text/markdown') || fn.endsWith('.md')) return 'md';
  if (mt.startsWith('text/csv') || fn.endsWith('.csv')) return 'csv';
  return undefined;
}

function guessContentType(fileName: string, kind: IncomingAttachment['kind']): string {
  if (kind === 'photo') return 'image/jpeg';
  if (kind === 'voice') return 'audio/ogg';
  if (kind === 'audio') return 'audio/mpeg';
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return 'application/octet-stream';
}
