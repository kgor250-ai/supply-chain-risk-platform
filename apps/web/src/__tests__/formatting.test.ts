import { describe, expect, it } from 'vitest';
import { formatDateTimeIst, formatInr } from '../api/client';

describe('Web formatting helpers', () => {
  it('formats INR amounts clearly', () => {
    expect(formatInr(18500)).toContain('18,500');
    expect(formatInr(null)).toBe('—');
  });

  it('formats ISO timestamps in Asia/Kolkata IST', () => {
    const out = formatDateTimeIst('2026-12-15T07:20:00Z');
    expect(out).toContain('IST');
    expect(out).toContain('12:50');
  });
});
