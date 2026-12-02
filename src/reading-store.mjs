import { createHash, randomUUID } from 'node:crypto';
import { completionTime, RequestError, today } from './domain.mjs';
import { chaptersFromStarts, heartbeatGapMs, pageSeconds, readingReward, readingStreak } from './reading-rules.mjs';
import { first, query, transaction } from './sql.mjs';

const historyPageSize = 40;
const bookFields = `
  b.id, b.title, b.author, b.format, b.origin, b.source_url AS sourceUrl, b.total_pages AS totalPages,
  b.words_per_page AS wordsPerPage, b.last_page AS lastPage, b.chapter_source AS chapterSource,
  (SELECT COUNT(*) FROM dbo.reading_page_reads WHERE book_id = b.id) AS readPages
`;
const eventFields = `
  e.id, e.child_id AS childId, e.book_id AS bookId, e.visit_id AS visitId, e.kind, e.first_page AS firstPage,
  e.last_page AS lastPage, e.seconds, e.words, e.new_words AS newWords, e.chapters, e.points,
  e.day, e.created_at AS createdAt
`;

async function rows(db, statement, params) {
  return (await query(db, statement, params)).recordset;
}

function totals(db, childId) {
  return first(db, `
    SELECT remainder, last_day AS lastDay, streak FROM dbo.reading_totals WHERE child_id = @childId
  `, { childId });
}

async function bookFor(db, childId, bookId) {
  const book = await first(db, `
    SELECT ${bookFields} FROM dbo.reading_books b WHERE b.id = @bookId AND b.child_id = @childId AND b.deleted_at IS NULL
  `, { bookId, childId });
  if (!book) throw new RequestError(404, '书架里没有这本书。');
  return book;
}

function checkPage(book, page) {
  if (page > book.totalPages) throw new RequestError(400, '所选页码超出这本书的范围。');
}

function chaptersFor(db, bookId) {
  return rows(db, `
    SELECT c.title, c.first_page AS firstPage, c.last_page AS lastPage,
      CONVERT(bit, IIF(r.first_page IS NULL, 0, 1)) AS completed
    FROM dbo.reading_chapters c LEFT JOIN dbo.reading_chapter_reads r ON r.book_id = c.book_id AND r.first_page = c.first_page
    WHERE c.book_id = @bookId ORDER BY c.first_page
  `, { bookId });
}

function insertChapters(db, bookId, chapters) {
  return query(db, `
    INSERT INTO dbo.reading_chapters (book_id, first_page, last_page, title)
    SELECT @bookId, first_page, last_page, title FROM OPENJSON(@chapters)
    WITH (first_page int '$.firstPage', last_page int '$.lastPage', title nvarchar(160) '$.title')
  `, { bookId, chapters: JSON.stringify(chapters) });
}

async function completeChapters(db, bookId, firstPage, lastPage) {
  const result = await query(db, `
    INSERT INTO dbo.reading_chapter_reads (book_id, first_page)
    OUTPUT inserted.first_page AS firstPage
    SELECT c.book_id, c.first_page FROM dbo.reading_chapters c
    WHERE c.book_id = @bookId AND c.first_page <= @lastPage AND c.last_page >= @firstPage
      AND NOT EXISTS (SELECT 1 FROM dbo.reading_chapter_reads r WHERE r.book_id = c.book_id AND r.first_page = c.first_page)
      AND c.last_page - c.first_page + 1 = (
        SELECT COUNT(*) FROM dbo.reading_page_reads p
        WHERE p.book_id = c.book_id AND p.page_number BETWEEN c.first_page AND c.last_page
      )
  `, { bookId, firstPage, lastPage });
  return result.recordset.map(({ firstPage }) => firstPage);
}

async function newReadPages(db, bookId, firstPage, lastPage) {
  const pages = Array.from({ length: lastPage - firstPage + 1 }, (_, index) => firstPage + index);
  const result = await query(db, `
    INSERT INTO dbo.reading_page_reads (book_id, page_number)
    SELECT @bookId, CONVERT(int, p.value) FROM OPENJSON(@pages) p
    WHERE NOT EXISTS (SELECT 1 FROM dbo.reading_page_reads r WHERE r.book_id = @bookId AND r.page_number = CONVERT(int, p.value))
  `, { bookId, pages: JSON.stringify(pages) });
  return result.rowsAffected[0];
}

function eventById(db, id) {
  return first(db, `SELECT ${eventFields} FROM dbo.reading_events e WHERE e.id = @id`, { id });
}

function checkEvent(event, childId, bookId, kind) {
  if (event && (event.childId !== childId || event.bookId !== bookId || event.kind !== kind)) {
    throw new RequestError(409, '记录编号已使用，请重新打开记录表单。');
  }
  return event;
}

function savePosition(db, bookId, page, at) {
  return query(db, 'UPDATE dbo.reading_books SET last_page = @page, opened_at = @now WHERE id = @bookId',
    { page, bookId, now: at.toISOString() });
}

function appendRange(ranges, first, last) {
  const previous = ranges.at(-1);
  if (previous && first <= previous.last + 1) previous.last = Math.max(previous.last, last);
  else ranges.push({ first, last });
}

function rangeLabel(ranges, unit, limit) {
  if (!ranges.length) return '';
  let label = '';
  for (const { first, last } of ranges) {
    const part = (label ? '、' : '') + (first === last ? first : `${first}–${last}`);
    if (label.length + part.length > limit) return `第 ${label} ${unit}等`;
    label += part;
  }
  return `第 ${label} ${unit}`;
}

function readingNote(events, chapters, format, streak) {
  const pages = [];
  const chapterRanges = [];
  const awardedChapters = new Set();
  let words = 0;
  for (const event of events) {
    words += event.words;
    if (event.firstPage) appendRange(pages, event.firstPage, event.lastPage);
    if (event.chapterStarts) {
      for (const start of JSON.parse(event.chapterStarts)) awardedChapters.add(start);
    }
  }
  let range = 0;
  for (const [index, { firstPage, lastPage }] of chapters.entries()) {
    while (pages[range]?.last < firstPage) range += 1;
    if (pages[range]?.first <= lastPage || awardedChapters.has(firstPage)) appendRange(chapterRanges, index + 1, index + 1);
  }
  return [
    rangeLabel(pages, '页', 128), rangeLabel(chapterRanges, '章', 100),
    words ? `${words} 字${format === 'paper' ? '（纸质书估算）' : ''}` : '',
    streak >= 7 ? `连续 ${streak} 天` : '',
  ].filter(Boolean).join(' · ');
}

export function createReadingStore(pool, { requireActive, insertActivity }) {
  const write = (user, operation) => transaction(pool, 'Exclusive', async (db) => {
    await requireActive(db, user.id);
    return operation(db, user.id);
  });

  async function saveVisitActivity(db, childId, book, { visitId, eventId, points, streak, at }) {
    const visit = { childId, bookId: book.id, visitId };
    const link = await first(db, `SELECT TOP (1) activity_id AS id FROM dbo.reading_events
      WHERE child_id = @childId AND book_id = @bookId AND visit_id = @visitId AND activity_id IS NOT NULL`, visit);
    if (!link && !points) return;
    const id = link?.id ?? randomUUID();
    const events = await rows(db, `
      SELECT first_page AS firstPage, last_page AS lastPage, words, chapter_starts AS chapterStarts
      FROM dbo.reading_events WHERE child_id = @childId AND book_id = @bookId AND visit_id = @visitId
      ORDER BY first_page
    `, visit);
    const note = readingNote(events, await chaptersFor(db, book.id), book.format, streak);
    const day = at ? today(at) : null;
    const time = at ? completionTime(at) : null;
    if (link) {
      await query(db, `
        UPDATE a SET points = a.points + @points,
          note = IIF(edits.note_changed = 1, a.note, @note),
          day = IIF(edits.day_changed = 1, a.day, COALESCE(@day, a.day)),
          completion_time = IIF(edits.time_changed = 1, a.completion_time, COALESCE(@time, a.completion_time))
        FROM dbo.activities a
        OUTER APPLY (
          SELECT MAX(IIF(JSON_VALUE(before_data, '$.note') <> JSON_VALUE(after_data, '$.note'), 1, 0)) AS note_changed,
            MAX(IIF(JSON_VALUE(before_data, '$.day') <> JSON_VALUE(after_data, '$.day'), 1, 0)) AS day_changed,
            MAX(IIF(COALESCE(JSON_VALUE(before_data, '$.completionTime'), '') <>
              COALESCE(JSON_VALUE(after_data, '$.completionTime'), ''), 1, 0)) AS time_changed
          FROM dbo.admin_record_changes WHERE kind = 'task' AND target_id = a.id
        ) edits WHERE a.id = @id AND a.child_id = @childId
      `, { id, childId, points, note, day, time });
    } else {
      await insertActivity(db, childId, {
        id, category: 'study', otherLabel: '', title: `阅读《${book.title.slice(0, 76).toWellFormed()}》`,
        points, day, completionTime: time, note,
      }, at.toISOString());
    }
    if (points) {
      await query(db, 'UPDATE dbo.reading_events SET activity_id = @id WHERE id = @eventId', { id, eventId });
    }
  }

  async function record(db, childId, book, { chapterStarts, ...event }, at) {
    const day = today(at);
    const previous = await totals(db, childId);
    const streak = readingStreak(previous, day, event.words > 0);
    const { points, remainder } = readingReward({
      remainder: previous?.remainder ?? 0, newWords: event.newWords, chapters: event.chapters, streak,
    });
    const createdAt = at.toISOString();
    if (event.words > 0) {
      await query(db, `
        UPDATE dbo.reading_totals SET remainder = @remainder, last_day = @day, streak = @streak WHERE child_id = @childId;
        IF @@ROWCOUNT = 0 INSERT INTO dbo.reading_totals (child_id, remainder, last_day, streak) VALUES (@childId, @remainder, @day, @streak);
      `, { childId, remainder, day, streak });
    }
    await query(db, `
      INSERT INTO dbo.reading_events (id, child_id, book_id, visit_id, kind, first_page, last_page,
        seconds, words, new_words, chapters, points, day, created_at, chapter_starts)
      VALUES (@id, @childId, @bookId, @visitId, @kind, @firstPage, @lastPage,
        @seconds, @words, @newWords, @chapters, @points, @day, @createdAt, @chapterStarts)
    `, { ...event, bookId: book.id, childId, points, day, createdAt,
      chapterStarts: chapterStarts ? JSON.stringify(chapterStarts) : null });
    await saveVisitActivity(db, childId, book, { visitId: event.visitId, eventId: event.id, points, streak, at });
    return { ...event, bookId: book.id, points, day, createdAt };
  }

  function updateTimer(user, bookId, id, { stopping = false, save = true } = {}) {
    return write(user, async (db, childId) => {
      const previous = checkEvent(await eventById(db, id), childId, bookId, 'ebook');
      if (previous) return { event: previous };
      const target = { id, childId, bookId };
      const timer = save && await first(db, `
        SELECT t.page_number AS page, t.visit_id AS visitId, t.started_at AS startedAt, t.last_seen AS lastSeen, p.word_count AS words
        FROM dbo.reading_timers t JOIN dbo.reading_pages p ON p.book_id = t.book_id AND p.page_number = t.page_number
        WHERE t.id = @id AND t.child_id = @childId AND t.book_id = @bookId
      `, target);
      const now = Date.now();
      const continuous = timer && now >= Number(timer.lastSeen) && now - Number(timer.lastSeen) <= heartbeatGapMs;
      const elapsedMs = continuous ? now - Number(timer.startedAt) : 0;
      if (elapsedMs >= pageSeconds * 1000) {
        const book = await bookFor(db, childId, bookId);
        const newPages = await newReadPages(db, bookId, timer.page, timer.page);
        const completed = await completeChapters(db, bookId, timer.page, timer.page);
        const event = await record(db, childId, book, {
          id, visitId: timer.visitId, kind: 'ebook', firstPage: timer.page, lastPage: timer.page, words: timer.words,
          newWords: newPages * timer.words, chapters: completed.length, seconds: Math.floor(elapsedMs / 1000),
        }, new Date(now));
        await query(db, 'DELETE FROM dbo.reading_timers WHERE id = @id', { id });
        return { event };
      }
      if (stopping) {
        await query(db, 'DELETE FROM dbo.reading_timers WHERE id = @id AND child_id = @childId AND book_id = @bookId', target);
        return { ok: true };
      }
      if (!timer) await bookFor(db, childId, bookId);
      if (!continuous) throw new RequestError(409, '这一页的计时已中断，请重新计时。');
      await query(db, 'UPDATE dbo.reading_timers SET last_seen = @now WHERE id = @id', { id, now });
      return { elapsedMs };
    });
  }

  return {
    shelf(user) {
      return transaction(pool, 'Shared', async (db) => {
        const day = today();
        const childId = user.id;
        const books = await rows(db, `
          SELECT ${bookFields} FROM dbo.reading_books b WHERE b.child_id = @childId AND b.deleted_at IS NULL
          ORDER BY b.opened_at DESC, b.created_at DESC, b.id
        `, { childId });
        const deletedBooks = await rows(db, `
          SELECT id, title, author, format, origin FROM dbo.reading_books
          WHERE child_id = @childId AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, id
        `, { childId });
        const daily = (await rows(db, `
          SELECT day, SUM(CONVERT(bigint, words)) AS words, SUM(CONVERT(bigint, points)) AS points
          FROM dbo.reading_events WHERE child_id = @childId AND day >= @lastWeek GROUP BY day ORDER BY day
        `, { childId, lastWeek: new Date(Date.parse(`${day}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10) }))
          .map((item) => ({ ...item, words: Number(item.words), points: Number(item.points) }));
        const current = daily.find((item) => item.day === day);
        const all = await first(db, `SELECT COALESCE(SUM(CONVERT(bigint, points)), 0) AS points
          FROM dbo.reading_events WHERE child_id = @childId`, { childId });
        const progress = await totals(db, childId);
        return {
          books, deletedBooks, day, daily, wordsToday: current?.words ?? 0, pointsToday: current?.points ?? 0,
          pointsTotal: Number(all.points), remainder: progress?.remainder ?? 0, streak: readingStreak(progress, day),
        };
      });
    },
    history(user, offset) {
      return transaction(pool, 'Shared', async (db) => {
        const records = await rows(db, `
          SELECT e.visit_id AS id, e.book_id AS bookId, COALESCE(MAX(NULLIF(e.kind, 'chapters')), 'chapters') AS kind,
            MAX(e.day) AS day, b.title, COALESCE(MIN(NULLIF(e.first_page, 0)), 0) AS firstPage,
            MAX(e.last_page) AS lastPage, SUM(IIF(e.first_page > 0, e.last_page - e.first_page + 1, 0)) AS pages,
            SUM(CONVERT(bigint, e.seconds)) AS seconds, SUM(CONVERT(bigint, e.words)) AS words,
            SUM(CONVERT(bigint, e.chapters)) AS chapters, SUM(CONVERT(bigint, e.points)) AS points,
            MAX(e.created_at) AS createdAt
          FROM dbo.reading_events e JOIN dbo.reading_books b ON b.id = e.book_id
          WHERE e.child_id = @childId
          GROUP BY e.visit_id, e.book_id, b.title
          ORDER BY MAX(e.day) DESC, MAX(e.created_at) DESC, e.visit_id DESC, e.book_id DESC
          OFFSET @offset ROWS FETCH NEXT ${historyPageSize + 1} ROWS ONLY
        `, { childId: user.id, offset });
        return {
          records: records.slice(0, historyPageSize).map((entry) => ({
            ...entry, seconds: Number(entry.seconds), words: Number(entry.words),
            chapters: Number(entry.chapters), points: Number(entry.points),
          })),
          next: records.length > historyPageSize ? offset + historyPageSize : null,
        };
      });
    },
    visitPages(user, { bookId, visitId }) {
      return rows(pool, `
        SELECT first_page AS page, words, seconds, points FROM dbo.reading_events
        WHERE child_id = @childId AND book_id = @bookId AND visit_id = @visitId AND kind = 'ebook'
        ORDER BY created_at, first_page
      `, { childId: user.id, bookId, visitId });
    },
    addBook(user, input) {
      const contentKey = input.pages
        ? createHash('sha256').update(input.pages.map(({ text }) => text).join('\n')).digest('hex') : null;
      return write(user, async (db, childId) => {
        const existingId = await first(db, `
          SELECT id, child_id AS childId, deleted_at AS deletedAt FROM dbo.reading_books WHERE id = @id
        `, { id: input.id });
        if (existingId && existingId.childId !== childId) throw new RequestError(409, '书籍编号已使用，请重新打开表单。');
        const sameContent = contentKey && await first(db, `
          SELECT id, deleted_at AS deletedAt FROM dbo.reading_books WHERE child_id = @childId AND content_key = @contentKey
        `, { childId, contentKey });
        const duplicate = sameContent || existingId;
        if (duplicate?.deletedAt) throw new RequestError(409, '这本书在「已删除」中，可以在那里恢复。');
        if (duplicate) return { id: duplicate.id, existing: true };
        const totalPages = input.pages?.length ?? input.totalPages;
        const chapterSource = input.chapters.length ? (input.pages ? 'import' : 'manual') : 'none';
        await query(db, `
          INSERT INTO dbo.reading_books (id, child_id, title, author, format, origin, source_url, content_key,
            total_pages, words_per_page, last_page, chapter_source, created_at)
          VALUES (@id, @childId, @title, @author, @format, @origin, @sourceUrl, @contentKey,
            @totalPages, @wordsPerPage, @lastPage, @chapterSource, @createdAt)
        `, {
          id: input.id, childId, title: input.title, author: input.author, format: input.format,
          origin: input.origin, sourceUrl: input.sourceUrl ?? null, contentKey, totalPages,
          wordsPerPage: input.wordsPerPage ?? null, lastPage: input.lastPage ?? 1, chapterSource, createdAt: new Date().toISOString(),
        });
        if (input.pages) {
          await query(db, `
            INSERT INTO dbo.reading_pages (book_id, page_number, content, word_count, source_page)
            SELECT @id, CONVERT(int, e.[key]) + 1, p.content, p.words, p.source_page
            FROM OPENJSON(@pages) e CROSS APPLY OPENJSON(e.value)
            WITH (content nvarchar(max) '$.text', words int '$.words', source_page int '$.sourcePage') p
          `, { id: input.id, pages: JSON.stringify(input.pages) });
        }
        if (input.chapters.length) await insertChapters(db, input.id, input.chapters);
        return { id: input.id, existing: false };
      });
    },
    book(user, bookId) {
      return transaction(pool, 'Shared', async (db) => ({
        ...await bookFor(db, user.id, bookId), chapters: await chaptersFor(db, bookId),
      }));
    },
    setBookDeleted(user, bookId, deleted) {
      return write(user, async (db, childId) => {
        const result = await query(db, `
          UPDATE dbo.reading_books SET deleted_at = CASE WHEN @deleted = 1 THEN COALESCE(deleted_at, @now) ELSE NULL END
          WHERE id = @bookId AND child_id = @childId
        `, { bookId, childId, deleted, now: new Date().toISOString() });
        if (!result.rowsAffected[0]) throw new RequestError(404, '书架里没有这本书。');
        if (deleted) {
          await query(db, 'DELETE FROM dbo.reading_timers WHERE child_id = @childId AND book_id = @bookId', { childId, bookId });
        }
        return { ok: true };
      });
    },
    page(user, bookId, page) {
      return transaction(pool, 'Shared', async (db) => {
        checkPage(await bookFor(db, user.id, bookId), page);
        const result = await first(db, `
          SELECT p.page_number AS page, p.source_page AS sourcePage, p.content AS text, p.word_count AS words,
            CONVERT(bit, IIF(r.page_number IS NULL, 0, 1)) AS counted
          FROM dbo.reading_pages p LEFT JOIN dbo.reading_page_reads r ON r.book_id = p.book_id AND r.page_number = p.page_number
          WHERE p.book_id = @bookId AND p.page_number = @page
        `, { bookId, page });
        if (!result) throw new RequestError(404, '这一页没有电子正文。');
        return result;
      });
    },
    position(user, bookId, page, opening) {
      return write(user, async (db, childId) => {
        const book = await bookFor(db, childId, bookId);
        const currentPage = opening ? book.lastPage : page;
        checkPage(book, currentPage);
        await savePosition(db, bookId, currentPage, new Date());
        return { page: currentPage };
      });
    },
    text(user, bookId) {
      return transaction(pool, 'Shared', async (db) => {
        const book = await bookFor(db, user.id, bookId);
        if (book.format === 'paper') throw new RequestError(400, '助读需要导入电子正文。');
        const chapters = await chaptersFor(db, bookId);
        const pages = await rows(db, `
          SELECT page_number AS page, content AS text, word_count AS words FROM dbo.reading_pages
          WHERE book_id = @bookId ORDER BY page_number
        `, { bookId });
        return { ...book, chapters, pages };
      });
    },
    saveSplit(user, bookId, starts, visitId) {
      return write(user, async (db, childId) => {
        const book = await bookFor(db, childId, bookId);
        if (book.format === 'paper') throw new RequestError(400, '分章需要电子正文。');
        if (book.chapterSource !== 'none') return { chapters: await chaptersFor(db, bookId), points: 0 };
        const chapters = chaptersFromStarts(starts, book.totalPages);
        await insertChapters(db, bookId, chapters);
        await query(db, "UPDATE dbo.reading_books SET chapter_source = 'ai' WHERE id = @bookId", { bookId });
        const completed = await completeChapters(db, bookId, 1, book.totalPages);
        const id = randomUUID();
        const at = new Date(Date.now());
        const event = completed.length ? await record(db, childId, book, {
          id, visitId: visitId ?? id, kind: 'chapters', firstPage: 0, lastPage: 0, words: 0, newWords: 0, seconds: 0,
          chapterStarts: completed, chapters: completed.length,
        }, at) : null;
        if (!event && visitId) {
          const streak = readingStreak(await totals(db, childId), today(at));
          await saveVisitActivity(db, childId, book, { visitId, points: 0, streak });
        }
        return { chapters: await chaptersFor(db, bookId), points: event?.points ?? 0 };
      });
    },
    paper(user, bookId, { id, firstPage, lastPage, seconds }) {
      return write(user, async (db, childId) => {
        const book = await bookFor(db, childId, bookId);
        if (book.format !== 'paper') throw new RequestError(400, '电子书由阅读器计时。');
        const existing = checkEvent(await eventById(db, id), childId, bookId, 'paper');
        if (existing) return { ...existing, savedPage: book.lastPage };
        checkPage(book, lastPage);
        const pages = lastPage - firstPage + 1;
        if (pages < 1 || seconds < pages * pageSeconds) {
          throw new RequestError(400, '请检查页码范围，每页须阅读至少 30 秒。');
        }
        const newlyRead = await newReadPages(db, bookId, firstPage, lastPage);
        const completed = await completeChapters(db, bookId, firstPage, lastPage);
        const at = new Date(Date.now());
        const savedPage = Math.min(lastPage + 1, book.totalPages);
        await savePosition(db, bookId, savedPage, at);
        const event = await record(db, childId, book, {
          id, visitId: id, kind: 'paper', firstPage, lastPage, seconds, words: pages * book.wordsPerPage,
          newWords: newlyRead * book.wordsPerPage, chapters: completed.length,
        }, at);
        return { ...event, savedPage };
      });
    },
    startTimer(user, bookId, { id, page, visitId }) {
      return write(user, async (db, childId) => {
        const book = await bookFor(db, childId, bookId);
        checkPage(book, page);
        if (book.format === 'paper') throw new RequestError(400, '纸质书可以手动记录。');
        const existing = await first(db, `
          SELECT ${eventFields} FROM dbo.reading_events e
          WHERE e.child_id = @childId AND e.visit_id = @visitId AND e.book_id = @bookId AND e.first_page = @page AND e.kind = 'ebook'
        `, { childId, visitId, bookId, page });
        if (existing) return { event: existing };
        if (await eventById(db, id)) throw new RequestError(409, '计时编号已使用，请重新计时。');
        const now = Date.now();
        const timer = await first(db, `SELECT id, child_id AS childId, book_id AS bookId, page_number AS page,
          visit_id AS visitId, started_at AS startedAt, last_seen AS lastSeen FROM dbo.reading_timers WHERE id = @id`, { id });
        if (timer) {
          if (timer.childId !== childId || timer.bookId !== bookId || timer.page !== page || timer.visitId !== visitId
              || now - Number(timer.lastSeen) > heartbeatGapMs) throw new RequestError(409, '计时已结束，请重新计时。');
          return { elapsedMs: now - Number(timer.startedAt) };
        }
        await query(db, `
          DELETE FROM dbo.reading_timers WHERE child_id = @childId;
          INSERT INTO dbo.reading_timers (child_id, id, book_id, page_number, visit_id, started_at, last_seen)
          VALUES (@childId, @id, @bookId, @page, @visitId, @now, @now);
        `, { childId, id, bookId, page, visitId, now });
        return { elapsedMs: 0 };
      });
    },
    pulse(user, bookId, id) {
      return updateTimer(user, bookId, id);
    },
    stopTimer(user, bookId, id, save = false) {
      return updateTimer(user, bookId, id, { stopping: true, save });
    },
  };
}
