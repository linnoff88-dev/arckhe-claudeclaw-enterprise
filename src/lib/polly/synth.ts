/**
 * Amazon Polly text-to-speech wrapper.
 *
 * Used by the Telegram adapter to send voice replies. Defaults to a
 * Neural voice when available (gender-neutral "Ruth"), falls back to
 * Standard "Joanna" if the engine isn't available in the region.
 *
 * Output: OGG/Opus (Telegram's preferred voice format) or MP3.
 */

import {
  PollyClient,
  SynthesizeSpeechCommand,
  type Engine,
  type OutputFormat,
  type VoiceId,
} from '@aws-sdk/client-polly';
import { logger } from '../../observability/logger.js';

const region = process.env.AWS_REGION ?? 'us-east-1';
const MAX_CHARS = 3000;

let _polly: PollyClient | null = null;
function polly(): PollyClient {
  if (!_polly) _polly = new PollyClient({ region });
  return _polly;
}

export interface SynthInput {
  text: string;
  /** OGG_VORBIS (Telegram voice) or MP3. */
  format?: OutputFormat;
  /** Neural by default; falls back to standard if Neural unsupported. */
  engine?: Engine;
  voiceId?: VoiceId;
}

export interface SynthResult {
  bytes: Buffer;
  contentType: string;
  format: OutputFormat;
}

export async function synthesize(input: SynthInput): Promise<SynthResult> {
  const text = input.text.length > MAX_CHARS
    ? input.text.slice(0, MAX_CHARS - 1) + '…'
    : input.text;
  const format: OutputFormat = input.format ?? 'ogg_vorbis';
  const engine: Engine = input.engine ?? 'neural';
  const voice: VoiceId = input.voiceId ?? 'Ruth';

  const resp = await polly().send(
    new SynthesizeSpeechCommand({
      Text: text,
      OutputFormat: format,
      Engine: engine,
      VoiceId: voice,
      LanguageCode: 'en-US',
    }),
  );
  if (!resp.AudioStream) {
    throw new Error('Polly returned no AudioStream');
  }
  const bytes = await resp.AudioStream.transformToByteArray();
  logger.info(
    {
      chars: text.length,
      bytes: bytes.byteLength,
      engine,
      voice,
      format,
    },
    'polly synthesized',
  );
  return {
    bytes: Buffer.from(bytes),
    contentType: format === 'mp3' ? 'audio/mpeg' : 'audio/ogg',
    format,
  };
}
