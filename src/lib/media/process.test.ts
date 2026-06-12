import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  killSwitchMock,
  transcribeMock,
  ingestChatMediaMock,
  writeAuditMock,
  s3SendMock,
} = vi.hoisted(() => ({
  killSwitchMock: vi.fn(),
  transcribeMock: vi.fn(),
  ingestChatMediaMock: vi.fn(),
  writeAuditMock: vi.fn(),
  s3SendMock: vi.fn(),
}));

vi.mock('../state/kill-switches-repo.js', () => ({
  isKillSwitchActive: killSwitchMock,
}));
vi.mock('../transcribe/transcriber.js', () => ({
  transcribeAudio: transcribeMock,
}));
vi.mock('./chat-kb-ingest.js', () => ({
  ingestChatMedia: ingestChatMediaMock,
  ingestFormatFor: (name: string) =>
    /\.(pdf|docx|pptx|txt|md|csv|html)$/i.test(name) ? 'x' : null,
  buildKbConfirmation: vi.fn(),
}));
vi.mock('../audit/audit-writer.js', () => ({
  writeAudit: writeAuditMock,
}));
vi.mock('../observability/xray.js', () => ({
  captureAwsClient: <T,>(c: T): T => c,
}));
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: class {
    send = s3SendMock;
  },
  PutObjectCommand: class {
    constructor(public input: unknown) {}
  },
}));

process.env.RAW_BUCKET = 'raw-test-bucket';
const { processMedia } = await import('./process.js');

const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(16, 1),
]);

function input(over: Record<string, unknown> = {}) {
  return {
    surface: 'telegram' as const,
    agentId: 'main',
    targetAgentId: 'ops',
    chatId: 'owner:mark',
    kind: 'photo' as const,
    fileName: 'pic.jpg',
    bytes: JPEG,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  killSwitchMock.mockResolvedValue({ active: false });
  s3SendMock.mockResolvedValue({});
  ingestChatMediaMock.mockResolvedValue(null);
});

describe('processMedia', () => {
  it('refuses when media_upload_disabled is active', async () => {
    killSwitchMock.mockResolvedValue({ active: true, reason: 'test' });
    const out = await processMedia(input());
    expect(out.ackText).toContain('temporarily disabled');
    expect(out.blocks).toHaveLength(0);
    expect(s3SendMock).not.toHaveBeenCalled();
  });

  it('builds an image block for photos and proceeds (empty ack)', async () => {
    const out = await processMedia(input());
    expect(out.blocks).toEqual([
      expect.objectContaining({ kind: 'image', format: 'jpeg' }),
    ]);
    expect(out.ackText).toBe('');
    expect(out.s3Url).toBe(`s3://raw-test-bucket/${out.s3Key}`);
    expect(out.s3Key).toMatch(/^telegram\/owner:mark\//);
  });

  it('builds a document block for pdfs AND ingests into the KB', async () => {
    ingestChatMediaMock.mockResolvedValue({
      docId: 'chat-1',
      scope: 'ops-scope',
      chunks: 5,
      deduped: false,
    });
    const out = await processMedia(
      input({ kind: 'document', fileName: 'report.pdf', mimeType: 'application/pdf', bytes: Buffer.from('%PDF-1.4') }),
    );
    expect(out.blocks).toEqual([
      expect.objectContaining({ kind: 'document', format: 'pdf' }),
    ]);
    expect(out.ackText).toBe('');
    expect(out.kb).toEqual(expect.objectContaining({ chunks: 5 }));
    expect(ingestChatMediaMock).toHaveBeenCalledWith(
      expect.objectContaining({ targetAgentId: 'ops', surface: 'telegram', fileName: 'report.pdf' }),
    );
  });

  it('docx gets no inline block but the ack carries the KB confirmation', async () => {
    ingestChatMediaMock.mockResolvedValue({
      docId: 'chat-2',
      scope: 'default',
      chunks: 3,
      deduped: false,
    });
    const out = await processMedia(
      input({ kind: 'document', fileName: 'notes.docx', bytes: Buffer.from('zipzip') }),
    );
    expect(out.blocks).toHaveLength(0);
    expect(out.ackText).toContain('indexed it into the knowledge base');
    expect(out.ackText).toContain('3 chunks');
  });

  it('voice notes get transcribed and proceed', async () => {
    transcribeMock.mockResolvedValue({ transcript: 'hello world', jobName: 'j1' });
    const out = await processMedia(
      input({ kind: 'voice', fileName: 'note.ogg', mimeType: 'audio/ogg', bytes: Buffer.alloc(10, 2) }),
    );
    expect(out.transcript).toBe('hello world');
    expect(out.transcriptKind).toBe('audio');
    expect(out.ackText).toBe('');
  });

  it('voice transcription failure degrades to an ack', async () => {
    transcribeMock.mockRejectedValue(new Error('transcribe down'));
    const out = await processMedia(
      input({ kind: 'voice', fileName: 'note.ogg', mimeType: 'audio/ogg', bytes: Buffer.alloc(10, 2) }),
    );
    expect(out.transcript).toBeUndefined();
    expect(out.ackText).toContain("Couldn't transcribe");
  });

  it('videos are stored with a coming-soon ack (understanding lands next increment)', async () => {
    const out = await processMedia(
      input({ kind: 'video', fileName: 'clip.mp4', mimeType: 'video/mp4', bytes: Buffer.alloc(32, 3) }),
    );
    expect(out.ackText).toContain("can't watch videos yet");
    expect(out.blocks).toHaveLength(0);
  });

  it('skips the raw S3 put when the object is pre-staged', async () => {
    const out = await processMedia(
      input({ s3Key: 'uploads/abc/report.pdf', s3Bucket: 'staging-bucket', kind: 'document', fileName: 'report.pdf', bytes: Buffer.from('%PDF-1.4') }),
    );
    expect(s3SendMock).not.toHaveBeenCalled();
    expect(out.s3Url).toBe('s3://staging-bucket/uploads/abc/report.pdf');
  });

  it('emits stage callbacks and survives a throwing callback', async () => {
    const stages: string[] = [];
    const out = await processMedia(input(), (s) => {
      stages.push(s);
      throw new Error('ui exploded');
    });
    expect(stages).toContain('storing');
    expect(out.blocks).toHaveLength(1);
  });

  it('audits the upload with kb info', async () => {
    ingestChatMediaMock.mockResolvedValue({
      docId: 'chat-9',
      scope: 'default',
      chunks: 2,
      deduped: false,
    });
    await processMedia(
      input({ kind: 'document', fileName: 'a.pdf', mimeType: 'application/pdf', bytes: Buffer.from('%PDF') }),
    );
    expect(writeAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'media_upload',
        surface: 'telegram',
        detail: expect.objectContaining({ kbDocId: 'chat-9' }),
      }),
    );
  });
});
