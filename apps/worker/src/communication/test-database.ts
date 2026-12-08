import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

class TestStatement {
  private values: SQLInputValue[] = [];
  constructor(private readonly statement: StatementSync) {}
  bind(...values: unknown[]): D1PreparedStatement {
    this.values = values as SQLInputValue[];
    return this as unknown as D1PreparedStatement;
  }
  async first<T>(column?: string): Promise<T | null> {
    const value = this.statement.get(...this.values);
    return (column ? value?.[column] : (value ?? null)) as T | null;
  }
  async all<T>(): Promise<D1Result<T>> {
    return {
      results: this.statement.all(...this.values) as T[],
      success: true,
      meta: { changes: 0 },
    } as D1Result<T>;
  }
  async run<T>(): Promise<D1Result<T>> {
    if (this.statement.columns().length > 0) return this.all<T>();
    const result = this.statement.run(...this.values);
    return {
      results: [],
      success: true,
      meta: { changes: Number(result.changes) },
    } as unknown as D1Result<T>;
  }
}

export function communicationTestDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const name of readdirSync('packages/db/migrations')
    .filter((name) => /^\d{4}.*\.sql$/.test(name))
    .sort()) {
    sqlite.exec(readFileSync(`packages/db/migrations/${name}`, 'utf8'));
  }
  // D1 executes batches atomically; the single SQLite connection cannot nest transactions.
  let batchQueue: Promise<unknown> = Promise.resolve();
  const database = {
    async exec(query: string) {
      sqlite.exec(query);
      return { count: 0, duration: 0 };
    },
    prepare(query: string) {
      return new TestStatement(sqlite.prepare(query)) as unknown as D1PreparedStatement;
    },
    async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const operation = batchQueue.then(async () => {
        sqlite.exec('BEGIN IMMEDIATE');
        try {
          const results = [];
          for (const statement of statements) results.push(await statement.run<T>());
          sqlite.exec('COMMIT');
          return results;
        } catch (error) {
          sqlite.exec('ROLLBACK');
          throw error;
        }
      });
      batchQueue = operation.catch(() => undefined);
      return operation;
    },
  } as unknown as D1Database;
  return { database, sqlite };
}
