import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const file = "0031_brief_goodwill_funding.sql";
const oldNames = [
  "streamlion_brief_reserve_v1",
  "streamlion_brief_debit_v1",
  "streamlion_brief_return_v1",
];
const newNames = [
  "streamlion_brief_reserve_v2",
  "streamlion_brief_debit_v2",
  "streamlion_brief_finish_v2",
];
const normalized = (sql) => sql?.trim().replace(/;$/, "").replace(/\s+/g, " ");

function classify(input, project = false) {
  if (!Array.isArray(input?.schema))
    throw Error("Provide the complete schema definitions; STOP.");
  const applied = input.schema.some((row) => newNames.includes(row.name));
  if (project && !applied) return input;
  const actual = new Map(input.schema.map((row) => [row.name, row]));
  if (actual.size !== input.schema.length)
    throw Error("Duplicate schema object; STOP.");
  const db = new DatabaseSync(":memory:");
  try {
    const apply = (name) =>
      db.exec(
        readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"),
      );
    const read = (name) =>
      db
        .prepare("SELECT name, type, sql FROM sqlite_master WHERE name=?")
        .get(name);
    apply("0016_brief_import.sql");
    const previous = oldNames.map(read);
    apply(file);
    const expected = applied ? newNames.map(read) : previous;
    const unexpected = applied ? oldNames : newNames;
    if (
      unexpected.some((name) => actual.has(name)) ||
      expected.some((row) => {
        const found = actual.get(row.name);
        return (
          found?.type !== row.type ||
          normalized(found.sql) !== normalized(row.sql)
        );
      })
    )
      throw Error(
        "Partial or altered brief funding trigger definitions; STOP.",
      );

    return project
      ? {
          ...input,
          schema: [
            ...input.schema.filter((row) => !newNames.includes(row.name)),
            ...previous,
          ],
        }
      : {
          migration: applied ? "already_applied" : "pending",
          file,
          activation: false,
        };
  } finally {
    db.close();
  }
}

export const briefGoodwillPreflight = (input) => classify(input);
export function projectBeforeBriefGoodwill(input) {
  const projected = classify(input, true);
  const name = "streamlion_brief_jobs_v1";
  const actual = projected.schema.find((row) => row.name === name);
  if (!/\bfailure_receipt\b/i.test(actual?.sql ?? "")) return projected;

  const db = new DatabaseSync(":memory:");
  try {
    const read = () =>
      db
        .prepare("SELECT name,type,sql FROM sqlite_master WHERE name=?")
        .get(name);
    db.exec(
      readFileSync(
        new URL("../migrations/0016_brief_import.sql", import.meta.url),
        "utf8",
      ),
    );
    const before = read();
    db.exec(
      readFileSync(
        new URL(
          "../migrations/0032_brief_failure_receipts.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const after = read();
    if (
      projected.schema.filter((row) => row.name === name).length !== 1 ||
      actual.type !== after.type ||
      normalized(actual.sql) !== normalized(after.sql)
    )
      throw Error("Partial/altered brief failure receipt schema; STOP.");
    return {
      ...projected,
      schema: projected.schema.map((row) => (row.name === name ? before : row)),
    };
  } finally {
    db.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(
      JSON.stringify(
        briefGoodwillPreflight(
          JSON.parse(readFileSync(process.argv[2], "utf8")),
        ),
      ),
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
