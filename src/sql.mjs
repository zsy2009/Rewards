import sql from 'mssql/msnodesqlv8.js';
import { readFile } from 'node:fs/promises';

export const rewardsDatabase = process.env.REWARDS_SQL_DATABASE || 'FamilyRewards';

function validDatabase(name) {
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name)) throw new Error('SQL Server 数据库名称格式有误。');
  return name;
}

export async function connect(database) {
  const pool = new sql.ConnectionPool({
    connectionString: `Driver={ODBC Driver 18 for SQL Server};Server=lpc:(local);Database=${validDatabase(database)};Trusted_Connection=yes;Encrypt=yes;TrustServerCertificate=yes;APP=FamilyRewards`,
    pool: { min: 0, max: 8 },
  });
  pool.on('error', (error) => console.error('SQL Server 连接池错误', error.message));
  return pool.connect();
}

export function query(target, statement, params = {}) {
  const request = target.request();
  for (const [key, value] of Object.entries(params)) {
    if (Buffer.isBuffer(value)) request.input(key, sql.VarBinary(sql.MAX), value);
    else request.input(key, value);
  }
  return request.query(statement);
}

export async function first(target, statement, params) {
  return (await query(target, statement, params)).recordset[0];
}

export async function transaction(pool, mode, operation) {
  const tx = pool.transaction();
  await tx.begin();
  try {
    await query(tx, `
      DECLARE @result int;
      EXEC @result = sp_getapplock @Resource = N'FamilyRewards', @LockMode = @mode,
        @LockOwner = N'Transaction', @LockTimeout = 5000;
      IF @result < 0 THROW 50001, 'FamilyRewards database is busy.', 1;
    `, { mode });
    const result = await operation(tx);
    await tx.commit();
    return result;
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  }
}

export async function createDatabase(database) {
  validDatabase(database);
  if (/^(master|model|msdb|tempdb)$/i.test(database)) throw new Error('请为家庭积分选择独立的数据库。');
  const pool = await connect('master');
  try {
    const { exists } = await first(pool, "SELECT IIF(DB_ID(@name) IS NULL, 0, 1) AS [exists]", { name: database });
    if (!exists) await pool.request().batch(`CREATE DATABASE [${database}]`);
    return !exists;
  } finally {
    await pool.close();
  }
}

export async function initializeSchema(pool) {
  const schemas = await Promise.all(['schema.sql', 'vocabulary-schema.sql', 'reading-schema.sql', 'admin-records-schema.sql']
    .map((name) => readFile(new URL(name, import.meta.url), 'utf8')));
  return transaction(pool, 'Exclusive', async (db) => {
    for (const schema of schemas) await query(db, schema);
  });
}
