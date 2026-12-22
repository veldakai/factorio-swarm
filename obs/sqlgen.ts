// SQL text for the loader: literals, escaped; and upserts that change nothing when nothing changed.
// Free text (notes, commit subjects) only ever enters SQL through lit().
export type Val = string | number | boolean | null | undefined | string[];
export type Row = Record<string, Val>;
export type TableSpec = { table: string; cols: string[]; key: string[] };

/** A SQL literal. Strings are single-quoted with quotes doubled (standard_conforming_strings is on, so backslashes are plain); NUL bytes are dropped. */
export function lit(v: Val): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return 'NULL';
    return String(v);
  }
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) return v.length ? `ARRAY[${v.map(lit).join(',')}]::text[]` : "'{}'::text[]";
  return "'" + v.replace(/\0/g, '').replace(/'/g, "''") + "'";
}

/** Quotes an identifier (table and column names come from constants; this guards the odd one such as commit). */
export const ident = (s: string): string => '"' + s.replace(/"/g, '""') + '"';

const keyOf = (t: TableSpec, r: Row): string => JSON.stringify(t.key.map((k) => r[k] ?? null));

/** The last row wins when two rows share a key (one statement may not touch a row twice). */
export function dedupe(t: TableSpec, rows: Row[]): Row[] {
  const m = new Map<string, Row>();
  for (const r of rows) m.set(keyOf(t, r), r);
  return [...m.values()];
}

/**
 * One statement that inserts new rows and updates changed ones, and prints "table|inserted|updated".
 * A row identical to the stored one is not written. Empty string when there are no rows.
 */
export function upsertSql(t: TableSpec, rows: Row[]): string {
  const uniq = dedupe(t, rows);
  if (!uniq.length) return '';
  const cols = t.cols.map(ident).join(', ');
  const values = uniq.map((r) => '(' + t.cols.map((c) => lit(r[c])).join(', ') + ')').join(',\n  ');
  const rest = t.cols.filter((c) => !t.key.includes(c));
  const action = rest.length
    ? `DO UPDATE SET ${rest.map((c) => `${ident(c)} = EXCLUDED.${ident(c)}`).join(', ')} WHERE (${rest.map((c) => 't.' + ident(c)).join(', ')}) IS DISTINCT FROM (${rest.map((c) => 'EXCLUDED.' + ident(c)).join(', ')})`
    : 'DO NOTHING';
  return `WITH r AS (
INSERT INTO swarm.${ident(t.table)} AS t (${cols}) VALUES
  ${values}
ON CONFLICT (${t.key.map(ident).join(', ')}) ${action}
RETURNING (xmax = 0) AS ins)
SELECT ${lit(t.table)} || '|' || count(*) FILTER (WHERE ins) || '|' || count(*) FILTER (WHERE NOT ins) FROM r;`;
}

/**
 * Deletes rows (within `where`) whose key is not among `rows`, by an anti-join against a temp table. A
 * `(a, b) NOT IN (thousands of tuples)` list is parsed recursively and ends in "stack depth limit exceeded".
 * The temp table takes the column types of the key, so the literals need no casts. Needs one transaction.
 */
function antiPrune(t: TableSpec, rows: Row[], where: string): string {
  const tmp = ident(`keep_${t.table}`);
  const cols = t.key.map(ident).join(', ');
  const values = dedupe(t, rows).map((r) => '(' + t.key.map((k) => lit(r[k])).join(', ') + ')').join(',\n  ');
  const match = t.key.map((k) => `k.${ident(k)} = d.${ident(k)}`).join(' AND ');
  return `CREATE TEMP TABLE ${tmp} ON COMMIT DROP AS SELECT ${cols} FROM swarm.${ident(t.table)} WITH NO DATA;
INSERT INTO ${tmp} VALUES
  ${values};
ANALYZE ${tmp};
WITH x AS (DELETE FROM swarm.${ident(t.table)} AS d WHERE ${where}NOT EXISTS (SELECT 1 FROM ${tmp} AS k WHERE ${match}) RETURNING 1)
SELECT ${lit(t.table + '-pruned')} || '|' || count(*) FROM x;
DROP TABLE ${tmp};`;
}

/** Deletes every row whose key is not among `rows` (the table follows its source exactly). Does nothing for an empty list: a failed read must not wipe the table. Prints "table-pruned|deleted". */
export function pruneAllSql(t: TableSpec, rows: Row[]): string {
  return rows.length ? antiPrune(t, rows, '') : '';
}

/** Deletes rows of the given scope values that are not among `rows` (a changed attribution leaves no stale row); prints "table-pruned|deleted". */
export function pruneSql(t: TableSpec, scopeCol: string, rows: Row[]): string {
  const scopes = [...new Set(rows.map((r) => r[scopeCol] as string))];
  return scopes.length ? antiPrune(t, rows, `d.${ident(scopeCol)} IN (${scopes.map(lit).join(', ')}) AND `) : '';
}
