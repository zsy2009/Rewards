import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { connect, createDatabase, first, initializeSchema, query, rewardsDatabase, transaction } from './sql.mjs';

const legacyPath = fileURLToPath(new URL('../data/rewards.sqlite', import.meta.url));
const tables = {
  users: ['id', 'username', 'name', 'role', 'legacy_admin', 'password_hash'],
  sessions: ['token_hash', 'user_id', 'expires_at'],
  invitations: ['id', 'token_hash', 'expires_at', 'closed', 'role'],
  activities: ['id', 'child_id', 'category', 'title', 'points', 'day', 'note', 'created_at'],
  redemptions: ['id', 'child_id', 'points', 'rate_cents', 'amount_cents', 'status', 'created_at'],
  evidence: ['id', 'mime_type', 'content'],
  redemption_events: ['redemption_id', 'status', 'actor_id', 'note', 'evidence_id', 'created_at'],
};

export async function migrateFromSqlite(filename, database = rewardsDatabase) {
  const source = new DatabaseSync(filename, { readOnly: true });
  let pool;
  try {
    source.exec('BEGIN');
    if (source.prepare('PRAGMA foreign_key_check').get()) throw new Error('旧数据库存在关联记录错误。');
    pool = await connect(database);
    await initializeSchema(pool);
    return await transaction(pool, 'Exclusive', async (target) => {
      const counts = {};
      for (const [table, columns] of Object.entries(tables)) {
        if (await first(target, `SELECT TOP (1) 1 AS present FROM dbo.${table}`)) {
          throw new Error('目标库已有积分系统数据，请为迁移使用空数据库。');
        }
        let count = 0;
        for (const row of source.prepare(`SELECT * FROM ${table}`).iterate()) {
          if (table === 'users') row.legacy_admin = row.role === 'child' ? row.legacy_admin ?? row.admin ?? 0 : 0;
          if (table === 'invitations') row.role ??= 'parent';
          if (row.content instanceof Uint8Array) row.content = Buffer.from(row.content);
          const values = Object.fromEntries(columns.map((column) => [column, row[column]]));
          await query(target, `
            INSERT INTO dbo.${table} (${columns.join(', ')})
            VALUES (${columns.map((column) => `@${column}`).join(', ')})
          `, values);
          count += 1;
        }
        counts[table] = count;
      }
      const rate = source.prepare('SELECT rate_cents AS rateCents FROM settings WHERE id = 1').get();
      await query(target, 'UPDATE dbo.settings SET rate_cents = @rateCents WHERE id = 1', rate);
      return counts;
    });
  } finally {
    source.close();
    await pool?.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const filename = resolve(process.argv[2] || legacyPath);
    if (process.argv[2] && !existsSync(filename)) throw new Error('找不到指定的 SQLite 数据库。');
    await createDatabase(rewardsDatabase);
    if (existsSync(filename)) {
      const counts = await migrateFromSqlite(filename);
      console.log(`已迁移到 SQL Server 数据库 ${rewardsDatabase}`, counts);
    } else {
      const pool = await connect(rewardsDatabase);
      try {
        await initializeSchema(pool);
      } finally {
        await pool.close();
      }
      console.log(`已初始化 SQL Server 数据库 ${rewardsDatabase}`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
