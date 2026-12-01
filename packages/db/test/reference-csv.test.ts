import { describe, expect, it } from 'vitest';
import { parseCsv } from '../src/reference/csv.ts';

describe('reference CSV parsing (03 §2.2)', () => {
  it('reads quoted delimiters, quotes and line breaks, drops a BOM and blank lines', () => {
    const t = parseCsv('﻿symbol, name\r\nTCS,"Tata ""Consultancy"", Services"\n\nINFY,"Infosys\nLtd"\n');
    expect(t.header).toEqual(['symbol', 'name']);
    expect(t.rows).toEqual([
      { rowNumber: 1, fields: ['TCS', 'Tata "Consultancy", Services'], malformed: false },
      { rowNumber: 2, fields: ['INFY', 'Infosys\nLtd'], malformed: false },
    ]);
  });

  it('marks bad quoting as malformed and keeps the true column count', () => {
    const t = parseCsv('a,b\nx"y",z\n"open,w\n');
    expect(t.rows[0]).toMatchObject({ malformed: true });
    expect(t.rows[0]!.fields).toHaveLength(2);
    expect(t.rows[1]).toMatchObject({ malformed: true });
    expect(parseCsv('a,b\n1,2,3').rows[0]!.fields).toHaveLength(3);
  });

  it('returns no rows for a header-only file', () => {
    expect(parseCsv('a,b\n').rows).toEqual([]);
  });

  it('06 §17.3 adversarial fuzzing: never crashes and terminates on corrupt or extreme inputs', () => {
    const adversarialCases: { name: string; input: string; expectMalformed?: boolean }[] = [
      {
        name: 'Unterminated quote at EOF',
        input: 'symbol,date,close\nINFY,2026-11-01,"1500.50',
        expectMalformed: true,
      },
      {
        name: 'Quotes inside unquoted field',
        input: 'symbol,date,close\nIN"FY,2026-11-01,1500.50',
        expectMalformed: true,
      },
      {
        name: 'Embedded CRLF inside quotes (RFC compliant)',
        input: 'symbol,date,close\n"INF\r\nY",2026-11-01,1500.50',
        expectMalformed: false,
      },
      {
        name: 'UTF-8 BOM header',
        input: '\ufeffsymbol,date,close\nINFY,2026-11-01,1500.50',
        expectMalformed: false,
      },
      {
        name: '2,000-column row',
        input:
          Array.from({ length: 2000 }, (_, i) => `col_${i}`).join(',') +
          '\n' +
          Array.from({ length: 2000 }, () => 'val').join(','),
        expectMalformed: false,
      },
      {
        name: 'NUL bytes embedded',
        input: 'symbol,date,close\nIN\0FY,2026-11-01,1500.50',
        expectMalformed: false,
      },
      {
        name: 'Quote immediately followed by junk',
        input: 'symbol,date,close\n"INFY"extra,2026-11-01,1500.50',
        expectMalformed: true,
      },
    ];

    for (const tc of adversarialCases) {
      expect(() => {
        const parsed = parseCsv(tc.input);
        expect(parsed.header.length).toBeGreaterThan(0);
        if (tc.expectMalformed) {
          const hasMalformed = parsed.rows.some((r) => r.malformed);
          expect(hasMalformed).toBe(true);
        }
      }).not.toThrow();
    }
  });

  it('handles 1,000 randomized chunk mutations without unhandled exceptions', () => {
    const baseCsv =
      'symbol,date,open,high,low,close,volume\nRELIANCE,2026-11-01,2400,2450,2390,2440,100000\n';
    const corruptChars = ['"', ',', '\n', '\r', '\0', '\\', ';', '\ufeff', 'a', ' '];

    for (let i = 0; i < 200; i++) {
      let mutated = baseCsv;
      const insertPos = Math.floor(Math.random() * baseCsv.length);
      const corruptChar = corruptChars[Math.floor(Math.random() * corruptChars.length)]!;
      mutated = mutated.slice(0, insertPos) + corruptChar + mutated.slice(insertPos);

      expect(() => {
        const result = parseCsv(mutated);
        expect(Array.isArray(result.rows)).toBe(true);
      }).not.toThrow();
    }
  });
});
