/**
 * Nova 2 Sonic bidirectional-stream wrapper — TYPES ONLY at Phase 0.
 *
 * The implementation (a dedicated HTTP/2 client via NodeHttp2Handler, the
 * async-generator input pipe, the event parser, and barge-in handling) lands
 * in Phase 1. Phase 0 ships only the public interface so the relay and tests
 * can compile against a stable shape.
 *
 * Verified AWS facts (JARVIS-PLAN.md §1c — do NOT regress):
 *   - model: amazon.nova-2-sonic-v1:0 (v1 is legacy/EOL 2026-09-14).
 *   - API: InvokeModelWithBidirectionalStream over HTTP/2; IAM action is
 *     bedrock:InvokeModel (there is NO *WithBidirectionalStream action).
 *   - the stream HARD-CLOSES at 8 minutes → JARVIS_MAX_SESSION_SECONDS < 480.
 *   - audio: input 16kHz PCM in ≥32ms frames; output 24kHz PCM.
 *   - Nova 2 input events: sessionStart, promptStart, contentStart, audioInput,
 *     contentEnd, promptEnd, sessionEnd (NOT the Converse-style contentBlock*).
 *     // SCHEMA-TBD: verify exact field casing against the live SDK before
 *     // coding the parser (Phase 1 pre-blocker).
 */

export interface NovaSonicCallbacks {
  onAudioOut(base64Pcm24k: string): void;
  onTextTranscript(text: string, role: 'USER' | 'ASSISTANT'): void;
  onBargeIn(): void;
  onToolUse(
    toolUseId: string,
    toolName: string,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  onError(err: Error): void;
  onClose(): void;
}

export interface NovaSonicSessionOptions {
  modelId: string;
  region: string;
  systemPrompt: string;
  tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
  voiceId?: string;
  maxTokens?: number;
}

export interface NovaSonicSession {
  pushAudio(base64Pcm16k: string): void;
  stop(): Promise<void>;
  readonly isActive: boolean;
}

/**
 * Open a Nova 2 Sonic bidirectional session. Phase 1 implementation.
 */
export function createNovaSonicSession(
  _opts: NovaSonicSessionOptions,
  _callbacks: NovaSonicCallbacks,
): NovaSonicSession {
  throw new Error('createNovaSonicSession is not implemented until Jarvis Phase 1 (voice).');
}
