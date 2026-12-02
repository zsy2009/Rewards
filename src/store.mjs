import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { connect, first, initializeSchema, query, rewardsDatabase, transaction } from './sql.mjs';
import { RequestError, today } from './domain.mjs';
import { createVocabularyStore } from './vocabulary.mjs';
import { createReadingStore } from './reading-store.mjs';
import { activityPoints, createRecordManager, listRecordChanges } from './record-management.mjs';
export { RequestError, today } from './domain.mjs';

const sessionDuration = 7 * 24 * 60 * 60;
const inviteDuration = 24 * 60 * 60 * 1000;

export const categories = { study: '学习', exercise: '锻炼', practice: '实践', other: '其他' };
export const actions = {
  approve: { from: 'pending', to: 'approved', role: 'parent' },
  reject: { from: 'pending', to: 'rejected', role: 'parent' },
  transfer: { from: 'approved', to: 'transferred', role: 'parent', evidence: true },
  receive: { from: 'transferred', to: 'received', role: 'child', evidence: true },
};

function digest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function publicUser({ id, username, name, role, legacy_admin }) {
  return { id, username, name, role, canCreateAdmin: Boolean(legacy_admin) };
}

async function rows(target, statement, params) {
  return (await query(target, statement, params)).recordset;
}

function insertActivity(db, childId, activity, createdAt = new Date().toISOString()) {
  return query(db, `
    INSERT INTO dbo.activities (id, child_id, category, other_label, title, points, day, completion_time, note, created_at)
    VALUES (@id, @childId, @category, @otherLabel, @title, @points, @day, @completionTime, @note, @createdAt)
  `, { ...activity, childId, createdAt });
}

export async function openStore(database = rewardsDatabase) {
  const pool = await connect(database);
  try {
    await initializeSchema(pool);
  } catch (error) {
    await pool.close();
    throw error;
  }

  const write = (operation) => transaction(pool, 'Exclusive', operation);
  const anyUser = (db) => first(db, 'SELECT TOP (1) id FROM dbo.users');
  const userByUsername = (db, username) => first(db, 'SELECT * FROM dbo.users WHERE username = @username AND deleted_at IS NULL', { username });
  const activeUser = (db, id) => first(db, 'SELECT * FROM dbo.users WHERE id = @id AND deleted_at IS NULL', { id });
  const rate = async (db) => (await first(db, 'SELECT rate_cents FROM dbo.settings WHERE id = 1')).rate_cents;
  const redemption = (db, id) => first(db, 'SELECT child_id, status, revision FROM dbo.redemptions WHERE id = @id', { id });
  const validInvite = (db, token, role) => first(db, `
    SELECT id FROM dbo.invitations WHERE token_hash = @hash AND role = @role AND closed = 0 AND expires_at > @now
  `, { hash: digest(token), role, now: Date.now() });
  const endUserSessions = (db, id) => query(db, 'DELETE FROM dbo.sessions WHERE user_id = @id', { id });

  async function requireActive(db, id) {
    const user = await activeUser(db, id);
    if (!user) throw new RequestError(401, '该账号已停用，请重新登录。');
    return user;
  }

  async function balance(db, childId) {
    const result = await first(db, `
      SELECT
        (SELECT COALESCE(SUM(CONVERT(bigint, points)), 0) FROM dbo.activities WHERE child_id = @childId) AS earned,
        (SELECT COALESCE(SUM(CONVERT(bigint, points_delta)), 0) FROM dbo.admin_record_changes
          WHERE child_id = @childId AND kind = 'task') AS taskDelta,
        (SELECT COALESCE(SUM(CONVERT(bigint, points_delta)), 0) FROM dbo.admin_record_changes
          WHERE child_id = @childId AND kind = 'points') AS adjusted,
        (SELECT COALESCE(SUM(CONVERT(bigint, points)), 0) FROM dbo.redemptions
          WHERE child_id = @childId AND status IN ('pending', 'approved', 'transferred')) AS held,
        (SELECT COALESCE(SUM(CONVERT(bigint, points)), 0) FROM dbo.redemptions WHERE child_id = @childId AND status = 'received') AS spent
    `, { childId });
    const earned = Number(result.earned) + Number(result.taskDelta);
    const held = Number(result.held);
    const spent = Number(result.spent);
    return { earned, held, spent, available: earned + Number(result.adjusted) - held - spent };
  }

  async function allocateSession(db, id) {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    await query(db, 'DELETE FROM dbo.sessions WHERE expires_at <= @now', { now });
    await query(db, 'INSERT INTO dbo.sessions (token_hash, user_id, expires_at) VALUES (@hash, @id, @expiresAt)',
      { hash: digest(token), id, expiresAt: now + sessionDuration * 1000 });
    return { token, maxAge: sessionDuration };
  }

  async function insertAccount(db, { username, name, passwordHash }, role) {
    if (await userByUsername(db, username)) throw new RequestError(409, '该登录名已被使用。');
    const id = randomUUID();
    await query(db, `
      INSERT INTO dbo.users (id, username, name, role, password_hash) VALUES (@id, @username, @name, @role, @passwordHash)
    `, { id, username, name, role, passwordHash });
    return publicUser({ id, username, name, role });
  }

  async function register(db, account, role) {
    const user = await insertAccount(db, account, role);
    return { user, session: await allocateSession(db, user.id) };
  }

  async function addEvent(db, id, status, actor, note, screenshot, time, revision = 1) {
    let evidenceId = null;
    if (screenshot) {
      evidenceId = randomUUID();
      await query(db, 'INSERT INTO dbo.evidence (id, mime_type, content) VALUES (@id, @type, @bytes)',
        { id: evidenceId, type: screenshot.type, bytes: screenshot.bytes });
    }
    await query(db, `
      INSERT INTO dbo.redemption_events (redemption_id, status, actor_id, note, evidence_id, created_at, revision)
      VALUES (@id, @status, @actor, @note, @evidenceId, @time, @revision)
    `, { id, status, actor, note, evidenceId, time, revision });
  }

  const vocabulary = createVocabularyStore(pool, { requireActive, insertActivity });
  return {
    vocabulary,
    records: createRecordManager(pool, { balance, requireActive, vocabulary }),
    reading: createReadingStore(pool, { requireActive, insertActivity }),
    close: () => pool.close(),
    async initialized() { return Boolean(await anyUser(pool)); },
    userByUsername: (username) => userByUsername(pool, username),
    publicUser,
    makeSession(id, passwordHash) {
      return write(async (db) => {
        const user = await requireActive(db, id);
        if (user.password_hash !== passwordHash) throw new RequestError(401, '密码已更新，请重新登录。');
        return allocateSession(db, id);
      });
    },
    userBySession(token) {
      return first(pool, `
        SELECT u.* FROM dbo.sessions s JOIN dbo.users u ON u.id = s.user_id
        WHERE s.token_hash = @hash AND s.expires_at > @now AND u.deleted_at IS NULL
      `, { hash: digest(token), now: Date.now() });
    },
    endSession: (token) => query(pool, 'DELETE FROM dbo.sessions WHERE token_hash = @hash', { hash: digest(token) }),
    setup(account) {
      return write(async (db) => {
        if (await anyUser(db)) throw new RequestError(409, '系统已初始化，请登录。');
        return register(db, account, 'admin');
      });
    },
    createAdmin(childId, account) {
      return write(async (db) => {
        const child = await requireActive(db, childId);
        const admin = await first(db, "SELECT id FROM dbo.users WHERE role = 'admin' AND deleted_at IS NULL");
        if (!child.legacy_admin || admin) throw new RequestError(403, '只有原子女管理员可以创建独立管理员。');
        const result = await register(db, account, 'admin');
        await query(db, 'UPDATE dbo.users SET legacy_admin = 0 WHERE id = @childId', { childId });
        return result.session;
      });
    },
    createUser(account, role) {
      return write((db) => insertAccount(db, account, role));
    },
    renameUser(id, name) {
      return write(async (db) => {
        const result = await query(db, 'UPDATE dbo.users SET name = @name WHERE id = @id AND deleted_at IS NULL', { id, name });
        if (!result.rowsAffected[0]) throw new RequestError(404, '找不到这个账号。');
      });
    },
    deleteUser(id) {
      return write(async (db) => {
        const user = await activeUser(db, id);
        if (!user) throw new RequestError(404, '找不到这个账号。');
        if (user.role === 'admin') throw new RequestError(403, '管理员账号用于管理系统。');
        if (user.role === 'child' && await first(db, `
          SELECT TOP (1) id FROM dbo.redemptions WHERE child_id = @id AND status IN ('pending', 'approved', 'transferred')
        `, { id })) {
          throw new RequestError(409, '该子女账号还有进行中的兑换，请先处理完成。');
        }
        await endUserSessions(db, id);
        await query(db, 'DELETE FROM dbo.reading_timers WHERE child_id = @id', { id });
        await query(db, "UPDATE dbo.users SET deleted_at = @now, password_hash = '', legacy_admin = 0 WHERE id = @id",
          { id, now: new Date().toISOString() });
      });
    },
    async inviteValid(token, role) { return Boolean(await validInvite(pool, token, role)); },
    join(token, role, account) {
      return write(async (db) => {
        const invite = await validInvite(db, token, role);
        if (!invite) throw new RequestError(410, '邀请链接已过期或已使用。');
        const result = await register(db, account, role);
        await query(db, 'UPDATE dbo.invitations SET closed = 1 WHERE id = @id', invite);
        return result;
      });
    },
    changePassword(user, passwordHash) {
      return write(async (db) => {
        const current = await requireActive(db, user.id);
        if (current.password_hash !== user.password_hash) throw new RequestError(409, '密码已更新，请重新登录。');
        await query(db, 'UPDATE dbo.users SET password_hash = @passwordHash WHERE id = @id', { id: user.id, passwordHash });
        await endUserSessions(db, user.id);
        return allocateSession(db, user.id);
      });
    },
    dashboard(user, { childId, exchangeId }) {
      return transaction(pool, 'Shared', async (db) => {
        const children = user.role !== 'child' ? await rows(db, `
          SELECT u.id, u.name, CONVERT(bit, IIF(u.deleted_at IS NULL, 0, 1)) AS archived FROM dbo.users u
          WHERE u.role = 'child' AND (u.deleted_at IS NULL
            OR (@archived = 1 AND (
              EXISTS (SELECT 1 FROM dbo.activities a WHERE a.child_id = u.id)
              OR EXISTS (SELECT 1 FROM dbo.redemptions r WHERE r.child_id = u.id)
              OR EXISTS (SELECT 1 FROM dbo.admin_record_changes c WHERE c.child_id = u.id))))
          ORDER BY archived, u.username
        `, { archived: user.role === 'parent' }) : [];
        const linkedChild = user.role === 'parent' && exchangeId ? (await redemption(db, exchangeId))?.child_id : null;
        const child = user.role === 'child' ? { id: user.id, name: user.name }
          : children.find(({ id }) => id === (linkedChild ?? childId)) ?? children[0] ?? null;
        const selected = { childId: child?.id ?? null };
        const currentDay = today();
        const activities = await rows(db, `
          SELECT a.id, a.category, a.other_label AS otherLabel, a.title, ${activityPoints} AS points, a.day,
            a.completion_time AS completionTime, a.note, a.created_at AS createdAt, f.filename AS filename,
            v.kind AS vocabularyKind
          FROM dbo.activities a LEFT JOIN dbo.activity_files f ON f.activity_id = a.id
          LEFT JOIN dbo.vocabulary_actions v ON v.id = a.id AND v.points > 0
          WHERE a.child_id = @childId ORDER BY a.day DESC, a.completion_time DESC, a.created_at DESC, a.id
        `, selected);
        const redemptions = await rows(db, `
          SELECT id, points, rate_cents AS rateCents, amount_cents AS amountCents, status, created_at AS createdAt, revision
          FROM dbo.redemptions WHERE child_id = @childId ORDER BY created_at DESC, id
        `, selected);
        const events = await rows(db, `
          SELECT e.redemption_id AS redemptionId, e.status, e.note, e.evidence_id AS evidenceId,
            e.created_at AS createdAt, u.name AS actor, e.revision
          FROM dbo.redemption_events e JOIN dbo.redemptions r ON r.id = e.redemption_id
          JOIN dbo.users u ON u.id = e.actor_id WHERE r.child_id = @childId
          ORDER BY e.revision, CASE e.status WHEN 'pending' THEN 1 WHEN 'transferred' THEN 3 WHEN 'received' THEN 4 ELSE 2 END
        `, selected);
        const changes = await listRecordChanges(db, selected.childId, user.role);
        const grouped = Map.groupBy(events, ({ redemptionId }) => redemptionId);
        const amendments = Map.groupBy(changes.filter(({ kind }) => kind === 'redemption'), ({ targetId }) => targetId);
        for (const item of redemptions) {
          item.amountCents = Number(item.amountCents);
          item.events = grouped.get(item.id) ?? [];
          item.amendments = amendments.get(item.id) ?? [];
        }
        // A reading task uses the last saved date, while the overview counts points on the day they were earned.
        const { readingDelta } = await first(db, `
          SELECT COALESCE(SUM(IIF(e.day = @day, CONVERT(bigint, e.points), -CONVERT(bigint, e.points))), 0) AS readingDelta
          FROM dbo.reading_events e JOIN dbo.activities a ON a.id = e.activity_id
          WHERE e.child_id = @childId AND e.day <> a.day AND (e.day = @day OR a.day = @day)
            AND NOT EXISTS (SELECT 1 FROM dbo.admin_record_changes c WHERE c.kind = 'task' AND c.target_id = a.id
              AND JSON_VALUE(c.before_data, '$.day') <> JSON_VALUE(c.after_data, '$.day'))
        `, { ...selected, day: currentDay });
        const todayPoints = activities.filter((item) => item.day === currentDay).reduce((total, item) => total + item.points, Number(readingDelta));
        return {
          child, children, today: currentDay, todayPoints, balance: await balance(db, selected.childId),
          rateCents: await rate(db), activities, redemptions,
          changes,
        };
      });
    },
    addActivity(user, activity, file) {
      return write(async (db) => {
        await requireActive(db, user.id);
        const existing = await first(db, 'SELECT child_id FROM dbo.activities WHERE id = @id', { id: activity.id });
        if (existing) {
          if (existing.child_id === user.id) return activity.id;
          throw new RequestError(409, '记录编号冲突，请重新打开表单。');
        }
        await insertActivity(db, user.id, activity);
        if (file) await query(db, 'INSERT INTO dbo.activity_files (activity_id, filename, content) VALUES (@id, @filename, @bytes)',
          { id: activity.id, ...file });
        return activity.id;
      });
    },
    activityFile(user, id) {
      return first(pool, `
        SELECT f.filename, f.content AS bytes FROM dbo.activity_files f
        JOIN dbo.activities a ON a.id = f.activity_id
        WHERE f.activity_id = @id AND (@role IN ('parent', 'admin') OR a.child_id = @userId)
      `, { id, role: user.role, userId: user.id });
    },
    requestRedemption(user, request, screenshot) {
      return write(async (db) => {
        await requireActive(db, user.id);
        const existing = await redemption(db, request.id);
        if (existing) {
          if (existing.child_id === user.id) return request.id;
          throw new RequestError(409, '申请编号冲突，请重新打开表单。');
        }
        if (request.points > (await balance(db, user.id)).available) {
          throw new RequestError(409, '可用积分不足，请检查积分余额。');
        }
        const rateCents = await rate(db);
        if (request.rateCents !== rateCents) throw new RequestError(409, '兑换比例已更新，请查看新金额后重新申请。');
        const { id, points, note } = request;
        const time = new Date().toISOString();
        await query(db, `
          INSERT INTO dbo.redemptions (id, child_id, points, rate_cents, amount_cents, status, created_at)
          VALUES (@id, @childId, @points, @rateCents, @amountCents, 'pending', @time)
        `, { id, childId: user.id, points, rateCents, amountCents: points * rateCents, time });
        await addEvent(db, id, 'pending', user.id, note, screenshot, time);
        return id;
      });
    },
    advanceRedemption(user, id, action, note, screenshot, revision) {
      return write(async (db) => {
        await requireActive(db, user.id);
        const current = await redemption(db, id);
        if (!current || (user.role === 'child' && current.child_id !== user.id)) {
          throw new RequestError(404, '未找到兑换申请。');
        }
        if (current.revision !== revision) {
          throw new RequestError(409, '兑换金额已调整，请重新打开申请并确认金额。');
        }
        if (current.status === action.to) return;
        if (current.status !== action.from) throw new RequestError(409, '申请状态已变化，请刷新后查看。');
        await query(db, 'UPDATE dbo.redemptions SET status = @status WHERE id = @id', { id, status: action.to });
        await addEvent(db, id, action.to, user.id, note, screenshot, new Date().toISOString(), current.revision);
      });
    },
    screenshot(user, id) {
      return first(pool, `
        SELECT p.mime_type AS type, p.content AS bytes FROM dbo.evidence p
        JOIN dbo.redemption_events e ON e.evidence_id = p.id
        JOIN dbo.redemptions r ON r.id = e.redemption_id
        WHERE p.id = @id AND (@role IN ('parent', 'admin') OR r.child_id = @userId)
      `, { id, role: user.role, userId: user.id });
    },
    family() {
      return transaction(pool, 'Shared', async (db) => {
        const accounts = await rows(db, "SELECT id, name, username, role FROM dbo.users WHERE role IN ('child', 'parent') AND deleted_at IS NULL ORDER BY username");
        const invites = await rows(db, 'SELECT role, id, expires_at AS expiresAt FROM dbo.invitations WHERE closed = 0 AND expires_at > @now',
          { now: Date.now() });
        return {
          children: accounts.filter(({ role }) => role === 'child'),
          parents: accounts.filter(({ role }) => role === 'parent'),
          invitations: Object.fromEntries(invites.map(({ role, id, expiresAt }) => [role, { id, expiresAt: Number(expiresAt) }])),
          rateCents: await rate(db),
          vocabularyRules: await vocabulary.rules(db),
        };
      });
    },
    setRate(cents) {
      return write((db) => query(db, 'UPDATE dbo.settings SET rate_cents = @cents WHERE id = 1', { cents }));
    },
    issueInvite(role) {
      return write(async (db) => {
        const token = randomBytes(32).toString('base64url');
        const expiresAt = Date.now() + inviteDuration;
        await query(db, 'UPDATE dbo.invitations SET closed = 1 WHERE role = @role AND closed = 0', { role });
        await query(db, `
          INSERT INTO dbo.invitations (id, token_hash, expires_at, role) VALUES (@id, @hash, @expiresAt, @role)
        `, { id: randomUUID(), hash: digest(token), expiresAt, role });
        return { token, expiresAt };
      });
    },
    revokeInvite: (id) => query(pool, 'UPDATE dbo.invitations SET closed = 1 WHERE id = @id', { id }),
  };
}
