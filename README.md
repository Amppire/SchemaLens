# SchemaLens

SchemaLens replays plain PostgreSQL migrations, compares the resulting schema to committed SQL, and audits foreign key indexes. It writes a Markdown report to stdout for CI.

## Run a check

Requires Node.js 22+ and a disposable PostgreSQL 16+ server. Connect directly to a maintenance database such as `postgres` with a role that can create databases and run the project SQL. Use a server dedicated to CI or local development and run SQL you trust. SchemaLens executes both SQL inputs on that server.

```sh
npm ci
npm run build
node dist/cli.js check --url "$DATABASE_URL"
```

The default inputs are `migrations/*.sql` and `schema.sql`. Use `--migrations <directory>`, `--schema <file>`, and `--namespace <name>` to override them. The namespace defaults to `public`, and `DATABASE_URL` is used when `--url` is omitted.

- Migrations are top-level, regular `.sql` files sorted lexicographically by filename. Use zero-padded prefixes to control order. The declaration must build the desired schema starting from an empty database.
- SQL runs one file at a time in a single submission to PostgreSQL. Finish explicit transactions in the same file. Put commands such as `CREATE INDEX CONCURRENTLY` in standalone files. Use server SQL without psql commands or inline `COPY FROM STDIN` data.
- SchemaLens creates two uniquely named databases from `template0` and drops them on completion or a handled failure. Abrupt process termination can leave databases behind. The supplied URL is for provisioning scratch databases. The check compares replay against declared SQL.
- Drift covers tables, partition definitions and inheritance, views, materialized views, columns and their order, relation constraints, indexes, enum labels, and sequence definitions and ownership. Names are significant. Functions, triggers, policies, grants, comments, extension versions, other type definitions, and table data are outside the comparison. A missing selected namespace in the declaration is an input error.
- The index audit covers all foreign keys declared on tables in the selected namespace, including existing ones. It requires a valid, ready, non-partial B-tree index whose leading key columns match the FK columns in any order. Trailing key columns are allowed. Expression keys and `INCLUDE` columns cannot fill a required position. The audit evaluates index shape and does not model planner choices.

## CI

Use a fresh PostgreSQL service for the job. After building the CLI, run this in a GitHub Actions step or GitLab job to preserve the check's exit status and save the report.

```sh
check_exit=0
node dist/cli.js check > schemalens.md || check_exit=$?
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  cat schemalens.md >> "$GITHUB_STEP_SUMMARY"
fi
exit "$check_exit"
```

On GitLab, configure `schemalens.md` as a job artifact with `artifacts.when: always` to keep reports for failed checks. Exit code `0` means the check passed, `1` means drift or missing FK indexes were found, and `2` means usage or execution failed. Execution errors go to stderr.
