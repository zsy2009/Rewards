import { RequestError } from './domain.mjs';
import { first, query, transaction } from './sql.mjs';

export const activityPoints = `a.points + COALESCE((
  SELECT SUM(c.points_delta) FROM dbo.admin_record_changes c WHERE c.kind = 'task' AND c.target_id = a.id
), 0)`;

export async function listRecordChanges(db, childId, role) {
  const { recordset } = await query(db, `
    SELECT c.id, c.kind, c.target_id AS targetId, c.before_data AS beforeData, c.after_data AS afterData,
      c.points_delta AS pointsDelta, c.reason, c.created_at AS createdAt, u.name AS actor
    FROM dbo.admin_record_changes c JOIN dbo.users u ON u.id = c.actor_id
    WHERE c.child_id = @childId AND (@role = 'admin' OR c.kind IN ('points', 'redemption'))
    ORDER BY c.created_at DESC, c.id
  `, { childId, role });
  return recordset.map(({ beforeData, afterData, ...record }) => ({
    ...record, before: JSON.parse(beforeData), after: JSON.parse(afterData),
  }));
}

export function createRecordManager(pool, { balance, requireActive, vocabulary }) {
  const change = (administrator, kind, command, apply) => transaction(pool, 'Exclusive', async (db) => {
    if ((await requireActive(db, administrator.id)).role !== 'admin') {
      throw new RequestError(403, '此操作须由管理员完成。');
    }
    const { id, childId, targetId, reason } = command;
    const previous = await first(db, `
      SELECT child_id AS childId, actor_id AS actorId, kind, target_id AS targetId FROM dbo.admin_record_changes WHERE id = @id
    `, { id });
    if (previous) {
      if (previous.childId === childId && previous.actorId === administrator.id
          && previous.kind === kind && previous.targetId === targetId) return { id };
      throw new RequestError(409, '记录编号冲突，请重新打开表单。');
    }
    if (!await first(db, `
      SELECT id FROM dbo.users WHERE id = @childId AND role = 'child' AND deleted_at IS NULL
    `, { childId })) throw new RequestError(404, '未找到可编辑的子女账号。');

    const at = new Date();
    const { before, after, pointsDelta = 0 } = await apply(db, at);
    await query(db, `
      INSERT INTO dbo.admin_record_changes
        (id, child_id, actor_id, kind, target_id, before_data, after_data, points_delta, reason, created_at)
      VALUES (@id, @childId, @actorId, @kind, @targetId, @before, @after, @pointsDelta, @reason, @at)
    `, {
      id, childId, actorId: administrator.id, kind, targetId, before: JSON.stringify(before),
      after: JSON.stringify(after), pointsDelta, reason, at: at.toISOString(),
    });
    return { id };
  });

  function checkAvailable(available) {
    if (available < 0) throw new RequestError(409, '可用积分不足，请保留已兑换或已占用的积分。');
  }

  return {
    adjustPoints(user, command, delta) {
      return change(user, 'points', command, async (db) => {
        const { available } = await balance(db, command.childId);
        checkAvailable(available + delta);
        return { before: { available }, after: { available: available + delta }, pointsDelta: delta };
      });
    },
    editTask(user, command, task, expectedPoints) {
      return change(user, 'task', command, async (db) => {
        const { childId, targetId } = command;
        const current = await first(db, `
          SELECT a.title, a.category, a.other_label AS otherLabel, a.day, a.completion_time AS completionTime, a.note,
            ${activityPoints} AS points, v.kind AS vocabularyKind
          FROM dbo.activities a LEFT JOIN dbo.vocabulary_actions v ON v.id = a.id AND v.points > 0
          WHERE a.id = @targetId AND a.child_id = @childId
        `, { childId, targetId });
        if (!current) throw new RequestError(404, '未找到这条任务。');
        const { vocabularyKind, ...before } = current;
        if (before.points !== expectedPoints) throw new RequestError(409, '任务积分已更新，请重新打开后编辑。');
        const pointsDelta = task.points - before.points;
        checkAvailable((await balance(db, childId)).available + pointsDelta);
        const after = vocabularyKind ? { ...before, title: task.title, note: task.note, points: task.points } : task;
        await query(db, `
          UPDATE dbo.activities SET title = @title, category = @category, other_label = @otherLabel,
            day = @day, completion_time = @completionTime, note = @note
          WHERE id = @targetId AND child_id = @childId
        `, { ...after, targetId, childId });
        return { before, after, pointsDelta };
      });
    },
    editVocabulary(user, command, card) {
      return change(user, 'vocabulary', command, (db, at) => vocabulary.amendCard(db, command.childId, command.targetId, card, at));
    },
    editRedemption(user, command, points, revision) {
      return change(user, 'redemption', command, async (db) => {
        const { childId, targetId } = command;
        const current = await first(db, `
          SELECT points, rate_cents AS rateCents, status, revision, amount_cents AS amountCents
          FROM dbo.redemptions WHERE id = @targetId AND child_id = @childId
        `, { childId, targetId });
        if (!current) throw new RequestError(404, '未找到这笔兑换。');
        if (current.revision !== revision) throw new RequestError(409, '兑换金额已更新，请重新打开后编辑。');
        if (current.status !== 'pending' && current.status !== 'approved') {
          throw new RequestError(409, '只能在等待审批或转账时修改兑换积分。');
        }
        if (current.points === points) throw new RequestError(400, '请填写修改后的兑换积分。');
        checkAvailable((await balance(db, childId)).available + current.points - points);
        const before = { ...current, amountCents: Number(current.amountCents) };
        const after = { ...before, points, amountCents: points * before.rateCents, status: 'pending', revision: revision + 1 };
        await query(db, `
          UPDATE dbo.redemptions SET points = @points, amount_cents = @amountCents, status = @status, revision = @revision
          WHERE id = @targetId AND child_id = @childId
        `, { ...after, childId, targetId });
        return { before, after };
      });
    },
  };
}
