// Reads an uploaded candidates CSV and validates EVERY row with zod before anything is saved.
// Returns either all rows (ready to insert) or the full list of problems as { row, field, message }.
import { parse } from 'csv-parse/sync';
import { z } from 'zod';

export const CSV_COLUMNS = ['name', 'phone', 'attendancePct', 'marks', 'practicalPassed'];

/** A number from 0 to 100, written as digits (e.g. "62" or "62.5"). Empty text is NOT treated as 0. */
const zeroToHundred = z
  .string({ error: 'Required' })
  .trim()
  .regex(/^\d+(\.\d+)?$/, 'Must be a number')
  .transform(Number)
  .refine((n) => n <= 100, 'Must be between 0 and 100');

const rowSchema = z.object({
  name: z.string({ error: 'Required' }).trim().min(1, 'Required'),
  phone: z.string({ error: 'Required' }).trim().regex(/^\+?\d{10,15}$/, 'Must be 10-15 digits, optional leading +'),
  attendancePct: zeroToHundred,
  marks: zeroToHundred,
  practicalPassed: z
    .string({ error: 'Required' })
    .trim()
    .regex(/^(yes|no|true|false|1|0)$/i, 'Must be yes or no')
    .transform((value) => /^(yes|true|1)$/i.test(value)),
});

export type CandidateRow = z.infer<typeof rowSchema>;
export interface RowError {
  row: number; // line number in the file; line 1 is the header
  field: string;
  message: string;
}
export type CsvResult = { ok: true; rows: CandidateRow[] } | { ok: false; errors: RowError[] };

export function parseCandidatesCsv(text: string): CsvResult {
  let header: string[] = [];
  let parsed: { record: Record<string, string>; info: { lines: number } }[];
  try {
    parsed = parse(text, {
      bom: true, // Excel adds an invisible BOM character at the start of the file
      columns: (firstLine: string[]) => {
        header = firstLine.map((name) => name.trim()); // remember the header to check for missing columns
        return header;
      },
      info: true, // gives us the line number of every record
      relax_column_count: true, // a short row becomes "Required" errors instead of one parse error
      skip_empty_lines: true,
      trim: true,
    });
  } catch (err) {
    return { ok: false, errors: [{ row: 0, field: 'file', message: `CSV could not be read: ${(err as Error).message}` }] };
  }

  if (parsed.length === 0) {
    return { ok: false, errors: [{ row: 0, field: 'file', message: `CSV has no candidate rows. Header: ${CSV_COLUMNS.join(',')}` }] };
  }
  const missing = CSV_COLUMNS.filter((column) => !header.includes(column));
  if (missing.length > 0) {
    return { ok: false, errors: missing.map((field) => ({ row: 1, field, message: 'Missing column in header' })) };
  }

  const rows: CandidateRow[] = [];
  const errors: RowError[] = [];
  for (const { record, info } of parsed) {
    const result = rowSchema.safeParse(record);
    if (result.success) {
      rows.push(result.data);
    } else {
      for (const issue of result.error.issues) {
        errors.push({ row: info.lines, field: String(issue.path[0]), message: issue.message });
      }
    }
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, rows };
}
