import type { Client } from 'pg';

export interface SchemaObject {
  kind: string;
  name: string;
  definition: string;
}

export interface ForeignKey {
  name: string;
  table: string;
  columns: string[];
}

export async function snapshot(client: Client, namespace: string): Promise<SchemaObject[]> {
  // Fix name visibility so PostgreSQL deparses both databases the same way.
  await client.query('SET search_path TO pg_catalog');
  const result = await client.query<SchemaObject>(`
    WITH relations AS (
      SELECT c.*, format('%I.%I', n.nspname, c.relname) AS qualified
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm')
    ), objects AS (
      SELECT 'schema' AS kind, format('%I', nspname) AS name, '{}'::jsonb AS definition
      FROM pg_namespace WHERE nspname = $1
      UNION ALL
      SELECT 'relation', r.qualified, jsonb_build_object(
        'kind', r.relkind, 'persistence', r.relpersistence,
        'partition key', pg_get_partkeydef(r.oid),
        'partition bound', pg_get_expr(r.relpartbound, r.oid),
        'parents', ARRAY(
          SELECT format('%I.%I', n.nspname, p.relname)
          FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhparent
          JOIN pg_namespace n ON n.oid = p.relnamespace
          WHERE i.inhrelid = r.oid ORDER BY i.inhseqno
        ),
        'view query', CASE WHEN r.relkind IN ('v', 'm') THEN pg_get_viewdef(r.oid) END
      ) FROM relations r
      UNION ALL
      SELECT 'column', format('%s.%I', r.qualified, a.attname), jsonb_build_object(
        'position', row_number() OVER (PARTITION BY r.oid ORDER BY a.attnum),
        'type', format_type(a.atttypid, a.atttypmod), 'not null', a.attnotnull,
        'identity', a.attidentity, 'generated', a.attgenerated,
        'collation', CASE WHEN co.oid IS NOT NULL THEN format('%I.%I', cn.nspname, co.collname) END,
        'expression', pg_get_expr(d.adbin, d.adrelid)
      )
      FROM relations r JOIN pg_attribute a ON a.attrelid = r.oid
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      LEFT JOIN pg_collation co ON co.oid = a.attcollation
      LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace
      WHERE a.attnum > 0 AND NOT a.attisdropped
      UNION ALL
      SELECT 'constraint', format('%s.%I', r.qualified, c.conname), jsonb_build_object(
        'sql', pg_get_constraintdef(c.oid), 'validated', c.convalidated
      ) FROM relations r JOIN pg_constraint c ON c.conrelid = r.oid
      UNION ALL
      SELECT 'index', format('%I.%I', $1::text, idx.relname), jsonb_build_object(
        'sql', pg_get_indexdef(idx.oid), 'valid', i.indisvalid, 'ready', i.indisready
      )
      FROM relations r JOIN pg_index i ON i.indrelid = r.oid
      JOIN pg_class idx ON idx.oid = i.indexrelid
      UNION ALL
      SELECT 'enum', format('%I.%I', $1::text, t.typname),
        jsonb_agg(e.enumlabel ORDER BY e.enumsortorder)
      FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      JOIN pg_enum e ON e.enumtypid = t.oid
      WHERE n.nspname = $1 GROUP BY t.oid, t.typname
      UNION ALL
      SELECT 'sequence', format('%I.%I', $1::text, c.relname), jsonb_build_object(
        'type', format_type(s.seqtypid, NULL), 'start', s.seqstart,
        'increment', s.seqincrement, 'min', s.seqmin, 'max', s.seqmax,
        'cache', s.seqcache, 'cycle', s.seqcycle,
        'owned by', (
          SELECT format('%I.%I.%I', tn.nspname, t.relname, a.attname)
          FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
          JOIN pg_namespace tn ON tn.oid = t.relnamespace
          JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
          WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
            AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
        )
      )
      FROM pg_sequence s JOIN pg_class c ON c.oid = s.seqrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1
    )
    SELECT kind, name, definition::text FROM objects
    ORDER BY kind COLLATE "C", name COLLATE "C"
  `, [namespace]);
  return result.rows;
}

export async function missingForeignKeyIndexes(client: Client, namespace: string): Promise<ForeignKey[]> {
  const result = await client.query<ForeignKey>(`
    SELECT fk.conname AS name, format('%I.%I', n.nspname, tbl.relname) AS "table",
      ARRAY(
        SELECT a.attname::text
        FROM unnest(fk.conkey) WITH ORDINALITY AS key(attnum, position)
        JOIN pg_attribute a ON a.attrelid = tbl.oid AND a.attnum = key.attnum
        ORDER BY key.position
      ) AS columns
    FROM pg_constraint fk JOIN pg_class tbl ON tbl.oid = fk.conrelid
    JOIN pg_namespace n ON n.oid = tbl.relnamespace
    WHERE fk.contype = 'f' AND fk.conparentid = 0 AND n.nspname = $1
      AND NOT EXISTS (
        SELECT FROM pg_index i JOIN pg_class idx ON idx.oid = i.indexrelid
        JOIN pg_am am ON am.oid = idx.relam
        WHERE i.indrelid = tbl.oid AND am.amname = 'btree'
          AND i.indisvalid AND i.indisready AND i.indislive
          AND i.indpred IS NULL AND i.indnkeyatts >= cardinality(fk.conkey)
          AND fk.conkey <@ ARRAY(
            SELECT key.attnum
            FROM unnest(i.indkey) WITH ORDINALITY AS key(attnum, position)
            WHERE key.position <= cardinality(fk.conkey)
          )
      )
    ORDER BY format('%I.%I', n.nspname, tbl.relname) COLLATE "C", fk.conname COLLATE "C"
  `, [namespace]);
  return result.rows;
}
