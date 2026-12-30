#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { compareDatabases, readInputs } from './replay.js';
import { report } from './report.js';

const help = `Usage: schemalens check [options]

  --url <url>              Disposable PostgreSQL server connection (or DATABASE_URL)
  --migrations <directory> SQL migrations in filename order (default: migrations)
  --schema <file>          SQL declaring the desired schema (default: schema.sql)
  --namespace <name>       PostgreSQL schema to compare and audit (default: public)
  --help, -h               Show help

Exit codes: 0 pass, 1 findings, 2 usage or execution error.
`;

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) {
    process.stdout.write(help);
    return;
  }
  if (args.shift() !== 'check') throw new Error('Expected the check command. Run schemalens --help.');
  const { values } = parseArgs({
    args,
    options: {
      url: { type: 'string' },
      migrations: { type: 'string', default: 'migrations' },
      schema: { type: 'string', default: 'schema.sql' },
      namespace: { type: 'string', default: 'public' },
      help: { type: 'boolean', short: 'h' }
    }
  });
  if (values.help) {
    process.stdout.write(help);
    return;
  }

  const connectionString = values.url ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error('Set --url or DATABASE_URL.');
  const url = URL.parse(connectionString);
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('Use a valid postgres:// or postgresql:// connection URL.');
  }
  if (!values.namespace.trim()) throw new Error('The namespace cannot be empty.');

  const inputs = await readInputs(values.migrations, values.schema);
  const { expected, actual, foreignKeys } = await compareDatabases(url, values.namespace, inputs);
  const result = report(values.namespace, inputs.migrations.length, expected, actual, foreignKeys);
  process.stdout.write(result.markdown);
  process.exitCode = result.passed ? 0 : 1;
}

main().catch(error => {
  console.error(`SchemaLens: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
});
