import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import {
  PdfExtractionError,
  DocxExtractionError,
  PptxExtractionError,
  extractPdfText,
  extractDocxText,
  extractPptxText,
} from './extractors.js';
import { detectFormat } from './ingest.js';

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

describe('extractPptxText', () => {
  it('rejects empty buffers', async () => {
    await expect(extractPptxText(Buffer.alloc(0))).rejects.toBeInstanceOf(
      PptxExtractionError,
    );
  });

  it('rejects non-zip magic bytes', async () => {
    await expect(extractPptxText(Buffer.from('not a zip'))).rejects.toBeInstanceOf(
      PptxExtractionError,
    );
  });

  it('rejects a zip with no slides', async () => {
    const zip = new JSZip();
    zip.file('docProps/app.xml', '<Properties/>');
    const buf = Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
    await expect(extractPptxText(buf)).rejects.toBeInstanceOf(PptxExtractionError);
  });

  it('extracts <a:t> runs from slides in order, decoding entities', async () => {
    const zip = new JSZip();
    zip.file('ppt/slides/slide2.xml', '<p:sld><a:t>Second</a:t> <a:t>slide</a:t></p:sld>');
    zip.file('ppt/slides/slide1.xml', '<p:sld><a:t>Roadmap &amp; Goals</a:t></p:sld>');
    zip.file('ppt/slides/slide10.xml', '<p:sld><a:t>Tenth</a:t></p:sld>');
    const buf = Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
    const out = await extractPptxText(buf);
    expect(out.slides).toBe(3);
    // slide1 before slide2 before slide10 (numeric, not lexical, order).
    expect(out.text).toBe('Roadmap & Goals\n\nSecond slide\n\nTenth');
  });
});

describe('detectFormat', () => {
  it('maps new + existing extensions', () => {
    expect(detectFormat('deck.pptx')).toBe('pptx');
    expect(detectFormat('talk.mp3')).toBe('audio');
    expect(detectFormat('voice.m4a')).toBe('audio');
    expect(detectFormat('paper.pdf')).toBe('pdf');
    expect(detectFormat('notes.md')).toBe('markdown');
    expect(detectFormat('page.html')).toBe('html');
    expect(detectFormat('contract.docx')).toBe('docx');
    expect(detectFormat('readme.txt')).toBe('text');
    expect(detectFormat(undefined)).toBe('text');
  });
});
