import { describe, it, expect } from 'vitest';
import { hasFilePreview, isTextFile } from './fileTypes';

describe('hasFilePreview', () => {
  it('offers the preview for every file the preview window shows, mails included', () => {
    expect(hasFilePreview('mail.eml', 'message/rfc822')).toBe(true);
    expect(hasFilePreview('mail.eml', '')).toBe(true);
    expect(hasFilePreview('scan.pdf', 'application/pdf')).toBe(true);
    expect(hasFilePreview('photo.jpg', 'image/jpeg')).toBe(true);
    expect(hasFilePreview('pv.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(true);
    expect(hasFilePreview('liste.csv', 'text/csv')).toBe(true);
    expect(hasFilePreview('appel.mp3', 'audio/mpeg')).toBe(true);
    expect(hasFilePreview('archive.zip', 'application/zip')).toBe(false);
  });

  it('does not read a mail as plain text', () => {
    expect(isTextFile('mail.eml', 'message/rfc822')).toBe(false);
    expect(isTextFile('notes.md', '')).toBe(true);
  });
});
