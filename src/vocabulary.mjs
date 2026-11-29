import { createHash } from 'node:crypto';
import { completionTime, RequestError, today } from './domain.mjs';
import { languages, normalizeWord } from './dictionary.mjs';
import { first, query, transaction } from './sql.mjs';
import { languageAwards } from '../public/vocabulary-points.js';

const learnedCountColumn = `(
  SELECT COALESCE(SUM(a.item_count), 0) FROM dbo.vocabulary_actions a
  WHERE a.card_id = c.id AND a.kind = 'learn'
) AS learnedCount`;

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function rules(db) {
  return first(db, `
    SELECT new_language_points AS newLanguagePoints, review_points AS reviewPoints FROM dbo.vocabulary_rules WHERE id = 1
  `);
}

async function previousAction(db, childId, id, kind, cardId = null) {
  const action = await first(db, `
    SELECT child_id AS childId, kind, card_id AS cardId, item_count AS count, points FROM dbo.vocabulary_actions WHERE id = @id
  `, { id });
  if (!action) return null;
  if (action.childId !== childId || action.kind !== kind || (cardId && action.cardId !== cardId)) {
    throw new RequestError(409, '记录编号冲突，请重新打开表单。');
  }
  return { cardId: action.cardId, count: action.count, points: action.points };
}

export function createVocabularyStore(pool, { requireActive, insertActivity }) {
  const write = (operation) => transaction(pool, 'Exclusive', operation);

  async function rewriteCard(db, { cardId, childId, primaryLanguage, terms, at, editing }) {
    const fingerprint = hash(JSON.stringify(terms.map(({ language, term }) => [language, normalizeWord(term)])
      .sort(([left], [right]) => left.localeCompare(right))));
    if (await first(db, `
      SELECT id FROM dbo.vocabulary_cards WHERE child_id = @childId AND fingerprint = @fingerprint AND id <> @cardId
    `, { childId, fingerprint, cardId })) {
      throw new RequestError(409, '这张单词卡已经收录。');
    }

    const header = { cardId, childId, primaryLanguage, fingerprint, updatedAt: at.toISOString() };
    if (editing) {
      await query(db, `
        UPDATE dbo.vocabulary_cards SET primary_language = @primaryLanguage, fingerprint = @fingerprint, updated_at = @updatedAt
        WHERE id = @cardId
      `, header);
    } else {
      await query(db, `
        INSERT INTO dbo.vocabulary_cards (id, child_id, primary_language, fingerprint, updated_at)
        VALUES (@cardId, @childId, @primaryLanguage, @fingerprint, @updatedAt)
      `, header);
    }

    const { recordset: oldTerms } = await query(db, 'SELECT language, learned FROM dbo.vocabulary_terms WHERE card_id = @cardId', { cardId });
    const previous = new Map(oldTerms.map(({ language, learned }) => [language, learned]));
    if (editing) await query(db, 'UPDATE dbo.vocabulary_terms SET term = NULL WHERE card_id = @cardId', { cardId });

    const credited = [];
    for (const { language, term, learn } of terms) {
      const learned = Boolean(previous.get(language) || learn);
      if (learned) {
        const key = { childId, language, wordKey: hash(normalizeWord(term)) };
        if (!await first(db, `
          SELECT 1 AS found FROM dbo.vocabulary_known_words WHERE child_id = @childId AND language = @language AND word_key = @wordKey
        `, key)) {
          await query(db, 'INSERT INTO dbo.vocabulary_known_words VALUES (@childId, @language, @wordKey)', key);
          if (!previous.get(language)) credited.push({ language, term });
        }
      }
      const statement = previous.has(language)
        ? 'UPDATE dbo.vocabulary_terms SET term = @term, learned = @learned WHERE card_id = @cardId AND language = @language'
        : 'INSERT INTO dbo.vocabulary_terms (card_id, language, term, learned) VALUES (@cardId, @language, @term, @learned)';
      await query(db, statement, { cardId, language, term, learned });
    }
    return credited;
  }

  async function cardSnapshot(db, childId, cardId) {
    const card = await first(db, `
      SELECT primary_language AS primaryLanguage, updated_at AS updatedAt
      FROM dbo.vocabulary_cards WHERE child_id = @childId AND id = @cardId
    `, { childId, cardId });
    if (!card) throw new RequestError(404, '找不到这张单词卡。');
    const { recordset: terms } = await query(db, `
      SELECT language, term, learned FROM dbo.vocabulary_terms WHERE card_id = @cardId AND term IS NOT NULL ORDER BY language
    `, { cardId });
    return { ...card, terms };
  }

  async function record(db, { id, childId, kind, cardId, count, points, title, note, at }) {
    await query(db, `
      INSERT INTO dbo.vocabulary_actions (id, child_id, kind, card_id, item_count, points)
      VALUES (@id, @childId, @kind, @cardId, @count, @points)
    `, { id, childId, kind, cardId, count, points });
    if (points > 0) {
      await insertActivity(db, childId, {
        id, title: title.slice(0, 80).toWellFormed(), category: 'study', points,
        note: note.slice(0, 300).toWellFormed(), otherLabel: '', day: today(at), completionTime: completionTime(at),
      }, at.toISOString());
    }
    return { cardId, count, points };
  }

  return {
    rules,
    list(user) {
      return transaction(pool, 'Shared', async (db) => {
        const childId = user.id;
        const day = today();
        const { recordset: cards } = await query(db, `
          SELECT c.id, c.primary_language AS primaryLanguage, c.updated_at AS updatedAt,
            (SELECT MAX(r.day) FROM dbo.vocabulary_reviews r WHERE r.card_id = c.id) AS lastReviewDay,
            ${learnedCountColumn}
          FROM dbo.vocabulary_cards c WHERE c.child_id = @childId ORDER BY c.updated_at DESC, c.id
        `, { childId });
        const { recordset: terms } = await query(db, `
          SELECT t.card_id AS cardId, t.language, t.term, t.learned
          FROM dbo.vocabulary_terms t JOIN dbo.vocabulary_cards c ON c.id = t.card_id
          WHERE c.child_id = @childId AND t.term IS NOT NULL
        `, { childId });
        const grouped = Map.groupBy(terms, ({ cardId }) => cardId);
        return {
          day, rules: await rules(db), languages,
          cards: cards.map((card) => ({ ...card, terms: grouped.get(card.id) ?? [] })),
        };
      });
    },
    setRules(values) {
      return write((db) => query(db, `
        UPDATE dbo.vocabulary_rules SET new_language_points = @newLanguagePoints, review_points = @reviewPoints WHERE id = 1
      `, values));
    },
    async amendCard(db, childId, cardId, { primaryLanguage, terms, updatedAt }, at) {
      const before = await cardSnapshot(db, childId, cardId);
      if (before.updatedAt !== updatedAt) throw new RequestError(409, '单词卡已更新，请重新打开后编辑。');
      const entries = terms.map(({ language, term }) => ({ language, term, learn: false }));
      await rewriteCard(db, { cardId, childId, primaryLanguage, terms: entries, at, editing: true });
      return { before, after: await cardSnapshot(db, childId, cardId) };
    },
    save(user, { id, cardId: editing, primaryLanguage, terms }) {
      return write(async (db) => {
        const childId = user.id;
        await requireActive(db, childId);
        const prior = await previousAction(db, childId, id, 'learn', editing || id);
        if (prior) return prior;
        const cardId = editing || id;
        const existingCard = editing ? await first(db, `
          SELECT ${learnedCountColumn} FROM dbo.vocabulary_cards c WHERE c.id = @cardId AND c.child_id = @childId
        `, { cardId, childId }) : null;
        if (editing && !existingCard) {
          throw new RequestError(404, '找不到这张单词卡。');
        }
        const at = new Date();
        const credited = await rewriteCard(db, { cardId, childId, primaryLanguage, terms, at, editing });
        const count = credited.length;
        const { newLanguagePoints } = await rules(db);
        const awards = languageAwards(newLanguagePoints, existingCard?.learnedCount ?? 0, count);
        const points = awards.reduce((total, award) => total + award, 0);
        const primary = terms.find(({ language }) => language === primaryLanguage);
        return record(db, {
          id, childId, kind: 'learn', cardId, count, points,
          title: `外语生词 · ${primary.term}`,
          note: credited.map(({ language, term }, index) => `${languages[language]} ${term} +${awards[index]} 分`).join('，'), at,
        });
      });
    },
    review(user, { id, cardIds, pointsPerWord }) {
      return write(async (db) => {
        const childId = user.id;
        await requireActive(db, childId);
        const prior = await previousAction(db, childId, id, 'review');
        if (prior) return prior;
        const at = new Date();
        const day = today(at);
        const keys = cardIds.map((_, index) => `selected${index}`);
        const params = Object.fromEntries(keys.map((key, index) => [key, cardIds[index]]));
        const { recordset: cards } = await query(db, `
          SELECT c.id, t.term, r.day AS reviewedDay
          FROM dbo.vocabulary_cards c
          JOIN dbo.vocabulary_terms t ON t.card_id = c.id AND t.language = c.primary_language
          LEFT JOIN dbo.vocabulary_reviews r ON r.card_id = c.id AND r.day = @day
          WHERE c.child_id = @childId AND c.id IN (${keys.map((key) => '@' + key).join(', ')})
            AND EXISTS (SELECT 1 FROM dbo.vocabulary_terms WHERE card_id = c.id AND learned = 1 AND term IS NOT NULL)
        `, { ...params, day, childId });
        if (cards.length !== cardIds.length) throw new RequestError(404, '部分单词卡无法复习，请刷新后重新选择。');
        const pending = cards.filter(({ reviewedDay }) => !reviewedDay);
        const { reviewPoints } = await rules(db);
        const count = pending.length;
        const result = await record(db, {
          id, childId, kind: 'review', cardId: null, count, points: count * (pointsPerWord ?? reviewPoints),
          title: `外语复习 · ${count} 个词条`, note: pending.map(({ term }) => term).join('，'), at,
        });
        for (const card of pending) {
          await query(db, 'INSERT INTO dbo.vocabulary_reviews (card_id, day, action_id) VALUES (@cardId, @day, @id)',
            { cardId: card.id, day, id });
        }
        return result;
      });
    },
  };
}
