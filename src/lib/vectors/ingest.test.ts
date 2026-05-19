import { describe, it, expect } from 'vitest';
import { PdfExtractionError, DocxExtractionError, extractPdfText, extractDocxText } from './extractors.js';

describe('extractPdfText', () => {
  it('rejects empty buffers', async () => {
    await expect(extractPdfText(Buffer.alloc(0))).rejects.toBeInstanceOf(
      PdfExtractionError,
    );
  });

  it('rejects non-PDF magic bytes', async () => {
    await expect(extractPdfText(Buffer.from('hello world'))).rejects.toBeInstanceOf(
      PdfExtractionError,
    );
  });
});

describe('extractDocxText', () => {
  it('rejects empty buffers', async () => {
    await expect(extractDocxText(Buffer.alloc(0))).rejects.toBeInstanceOf(
      DocxExtractionError,
    );
  });

  it('rejects non-zip magic bytes', async () => {
    await expect(extractDocxText(Buffer.from('not a zip'))).rejects.toBeInstanceOf(
      DocxExtractionError,
    );
  });
});
