import { connect, query, rewardsDatabase } from '../../src/sql.mjs';

try {
  const pool = await connect(rewardsDatabase);
  try {
    await query(pool, 'SELECT TOP (1) 1 FROM dbo.users');
  } finally {
    await pool.close();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
