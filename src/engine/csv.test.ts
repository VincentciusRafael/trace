// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  MAX_CSV_FILE_SIZE_BYTES,
  decodeCsvBytes,
  encodeCsvText,
  parseCsvBytes,
  parseCsvText,
  serializeCsv,
  validateCsvFileMeta,
} from './csv'
import { sha256Hex } from './hash'

describe('validateCsvFileMeta', () => {
  it('accepts a valid CSV file even when the browser omits the MIME type', () => {
    expect(validateCsvFileMeta({ name: 'sales.csv', size: 120, type: 'text/csv' })).toEqual([])
    expect(validateCsvFileMeta({ name: 'SALES.CSV', size: 120, type: '' })).toEqual([])
    expect(
      validateCsvFileMeta({ name: 'sales.csv', size: 120, type: 'application/vnd.ms-excel' }),
    ).toEqual([])
  })

  it('rejects wrong extensions, wrong MIME types, empty files, and oversized files', () => {
    const extensionIssues = validateCsvFileMeta({ name: 'sales.xlsx', size: 10, type: 'text/csv' })
    expect(extensionIssues.map((issue) => issue.code)).toContain('extension')

    const mimeIssues = validateCsvFileMeta({ name: 'sales.csv', size: 10, type: 'image/png' })
    expect(mimeIssues.map((issue) => issue.code)).toContain('mime')

    const emptyIssues = validateCsvFileMeta({ name: 'sales.csv', size: 0, type: 'text/csv' })
    expect(emptyIssues.map((issue) => issue.code)).toContain('empty')

    const largeIssues = validateCsvFileMeta({
      name: 'sales.csv',
      size: MAX_CSV_FILE_SIZE_BYTES + 1,
      type: 'text/csv',
    })
    expect(largeIssues.map((issue) => issue.code)).toContain('too_large')
  })
})

describe('parseCsvText / parseCsvBytes', () => {
  it('parses headers, quoted values, and infers column types deterministically', () => {
    const csv = [
      'id,name,amount,active,signup_date,note',
      '1,"Ada, Lovelace",10.5,true,2024-01-05,first',
      '2,"Grace ""Amazing"" Hopper",20,false,2024/1/6,',
      '3,Alan Turing,,TRUE,01/07/2024, spaced ',
    ].join('\n')

    const parsed = parseCsvText(csv)
    expect(parsed.errors).toEqual([])
    expect(parsed.warnings).toEqual([])
    expect(parsed.headers).toEqual(['id', 'name', 'amount', 'active', 'signup_date', 'note'])
    expect(parsed.rows).toHaveLength(3)
    expect(parsed.rows[0]?.name).toBe('Ada, Lovelace')
    expect(parsed.rows[1]?.name).toBe('Grace "Amazing" Hopper')
    expect(parsed.rows[2]?.amount).toBeNull()
    expect(parsed.rows[2]?.note).toBe(' spaced ')
    expect(parsed.schema).toEqual([
      { name: 'id', dataType: 'number', nullable: false },
      { name: 'name', dataType: 'string', nullable: false },
      { name: 'amount', dataType: 'number', nullable: true },
      { name: 'active', dataType: 'boolean', nullable: false },
      { name: 'signup_date', dataType: 'date', nullable: false },
      { name: 'note', dataType: 'string', nullable: true },
    ])
  })

  it('strips a BOM and handles CRLF and semicolon delimiters', () => {
    const bytes = encodeCsvText('\uFEFFa;b\r\n1;2\r\n')
    const parsed = parseCsvBytes(bytes)
    expect(parsed.errors).toEqual([])
    expect(parsed.headers).toEqual(['a', 'b'])
    expect(parsed.rows).toEqual([{ a: '1', b: '2' }])
  })

  it('pads short rows and ignores extra fields while reporting row warnings', () => {
    const parsed = parseCsvText('a,b\n1\n1,2,3\n')
    expect(parsed.errors).toEqual([])
    expect(parsed.rows).toEqual([
      { a: '1', b: null },
      { a: '1', b: '2' },
    ])
    expect(parsed.warnings).toHaveLength(2)
    expect(parsed.warnings[0]).toContain('Row 1 has 1 fields; expected 2')
    expect(parsed.warnings[1]).toContain('Row 2 has 3 fields; expected 2')
  })

  it('reports empty files, whitespace-only files, invalid UTF-8, and binary content clearly', () => {
    expect(parseCsvBytes(new Uint8Array())).toMatchObject({
      rows: [],
      errors: [expect.stringContaining('empty')],
    })
    expect(parseCsvText('   \n\n')).toMatchObject({
      errors: [expect.stringContaining('empty')],
    })
    expect(parseCsvBytes(new Uint8Array([0xff, 0xfe, 0x00]))).toMatchObject({
      errors: [expect.stringContaining('UTF-8')],
    })
    expect(decodeCsvBytes(new Uint8Array([0x61, 0x00, 0x62])).error).toContain('binary')
  })

  it('rejects header-only, empty-header, duplicate-header, and unclosed-quote CSVs', () => {
    expect(parseCsvText('a,b\n').errors[0]).toContain('no data rows')
    expect(parseCsvText('a,,c\n1,2,3\n').errors.join(' ')).toContain('Header column 2 is empty')
    expect(parseCsvText('a,a\n1,2\n').errors.join(' ')).toContain('Duplicate column')
    expect(parseCsvText('a,b\n1,"unterminated\n').errors.join(' ')).toContain('CSV syntax error')
  })

  it('serializes deterministic LF CSV that round-trips special characters', () => {
    const headers = ['a', 'b', 'c', 'd']
    const rows = [
      { a: '  spaced  ', b: 'comma,value', c: 'quote "here"', d: null },
      { a: 'line\nbreak', b: '1', c: 'true', d: '2024-01-01' },
    ]
    const text = serializeCsv(headers, rows)
    expect(text.endsWith('\n')).toBe(true)
    expect(text).not.toContain('\r')
    const reparsed = parseCsvText(text)
    expect(reparsed.errors).toEqual([])
    expect(reparsed.rows).toEqual(rows)
  })
})

describe('sha256Hex', () => {
  it('matches known SHA-256 vectors', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    expect(await sha256Hex(new Uint8Array())).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
  })
})
