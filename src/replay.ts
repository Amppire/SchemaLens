import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';
import { missingForeignKeyIndexes, snapshot } from './catalog.js';

interface SqlFile {
  path: string;
  sql: string;
}

export async function readInputs(directory: string, schemaPath: string) {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = entries.filter(entry => entry.isFile() && entry.name.endsWith('.sql'))
    .map(entry => entry.name).sort();
  if (paths.length === 0) throw new Error(`No .sql migration files in ${directory}`);
  const readSql = async (path: string): Promise<SqlFile> => ({ path, sql: await readFile(path, 'utf8') });
  const [schema, migrations] = await Promise.all([
    readSql(schemaPath),
    Promise.all(paths.map(path => readSql(join(directory, path))))
  ]);
  if (!schema.sql.trim()) throw new Error(`Declared schema file is empty: ${schemaPath}`);
  return { schema, migrations };
}

export async function compareDatabases(url: URL, namespace: string, inputs: Awaited<ReturnType<typeof readInputs>>) {
  const admin = new Client({ connectionString: url.href, connectionTimeoutMillis: 10_000 });
  const databases: string[] = [];
  let failed = false;

  async function inspect(files: SqlFile[], audit: boolean) {
    const name = `schemalens_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE DATABASE ${name} TEMPLATE template0`);
    databases.push(name);
    const databaseUrl = new URL(url);
    databaseUrl.pathname = `/${name}`;
    const client = new Client({ connectionString: databaseUrl.href, connectionTimeoutMillis: 10_000 });
    try {
      await client.connect();
      for (const file of files) {
        try {
          await client.query(file.sql);
          if (client.getTransactionStatus() !== 'I') {
            throw new Error('SQL file left an open transaction');
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`${file.path}: ${message}`, { cause: error });
        }
      }
    } finally {
      await client.end();
    }

    const reader = new Client({ connectionString: databaseUrl.href, connectionTimeoutMillis: 10_000 });
    try {
      // Use a fresh session so replay settings do not affect introspection.
      await reader.connect();
      return {
        objects: await snapshot(reader, namespace),
        foreignKeys: audit ? await missingForeignKeyIndexes(reader, namespace) : []
      };
    } finally {
      await reader.end();
    }
  }

  try {
    await admin.connect();
    const expected = await inspect([inputs.schema], false);
    if (!expected.objects.some(object => object.kind === 'schema')) {
      throw new Error(`Declared SQL did not create schema ${namespace}`);
    }
    const actual = await inspect(inputs.migrations, true);
    return { expected: expected.objects, actual: actual.objects, foreignKeys: actual.foreignKeys };
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    for (const name of databases) {
      try {
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } catch (error) {
        cleanupErrors.push(new Error(`Could not drop scratch database ${name}`, { cause: error }));
      }
    }
    try {
      await admin.end();
    } catch (error) {
      cleanupErrors.push(error);
    }
    if (cleanupErrors.length) {
      const message = cleanupErrors.map(error => String(error)).join('\n');
      if (!failed) throw new Error(message);
      console.error(message);
    }
  }
}
