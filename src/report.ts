import type { ForeignKey, SchemaObject } from './catalog.js';

function code(value: string): string {
  const escaped = value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('\r', '&#13;').replaceAll('\n', '&#10;');
  return `<code>${escaped}</code>`;
}

export function report(
  namespace: string,
  migrationCount: number,
  expected: SchemaObject[],
  actual: SchemaObject[],
  foreignKeys: ForeignKey[]
) {
  const key = (object: SchemaObject) => JSON.stringify([object.kind, object.name]);
  const expectedByKey = new Map(expected.map(object => [key(object), object]));
  const actualByKey = new Map(actual.map(object => [key(object), object]));
  const drift: string[] = [];

  for (const object of expected) {
    const replayed = actualByKey.get(key(object));
    if (!replayed) {
      drift.push(`- Missing ${object.kind} ${code(object.name)} in migration replay.`);
    } else if (replayed.definition !== object.definition) {
      drift.push(
        `- Changed ${object.kind} ${code(object.name)}.`,
        `  - Declared: ${code(object.definition)}`,
        `  - Replayed: ${code(replayed.definition)}`
      );
    }
  }
  for (const object of actual) {
    if (!expectedByKey.has(key(object))) {
      drift.push(`- Unexpected ${object.kind} ${code(object.name)} in migration replay.`);
    }
  }

  const passed = drift.length === 0 && foreignKeys.length === 0;
  const markdown = [
    '# SchemaLens',
    '',
    `**${passed ? 'Pass' : 'Fail'}** · PostgreSQL schema ${code(namespace)} · ${migrationCount} migration(s) replayed`,
    '',
    '## Schema drift',
    '',
    ...(drift.length ? drift : ['The replayed schema matches the declared schema for the supported objects.']),
    '',
    '## Foreign key indexes',
    '',
    ...(foreignKeys.length ? foreignKeys.map(fk =>
      `- ${code(fk.table)} constraint ${code(fk.name)} lacks a supporting B-tree index on (${fk.columns.map(code).join(', ')}).`
    ) : ['All audited foreign keys have a supporting B-tree index.']),
    ''
  ].join('\n');

  return { passed, markdown };
}
