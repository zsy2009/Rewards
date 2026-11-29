export const pageSeconds = 30;
export const heartbeatGapMs = 11_000;
export const charactersPerPoint = 600;
export const chapterPoints = 10;

const dayMs = 86_400_000;

export function readingStreak(totals, day, readToday = false) {
  if (totals?.lastDay === day) return totals.streak;
  const yesterday = new Date(Date.parse(`${day}T00:00:00Z`) - dayMs).toISOString().slice(0, 10);
  const streak = totals?.lastDay === yesterday ? totals.streak : 0;
  return streak + Number(readToday);
}

export function readingReward({ remainder, newWords, chapters, streak }) {
  const characters = remainder + newWords;
  const bonus = Math.floor(streak / 7);
  return {
    remainder: characters % charactersPerPoint,
    points: Math.floor(characters / charactersPerPoint) * (1 + bonus) + chapters * (chapterPoints + bonus),
    bonus,
  };
}

export function characterCount(text) {
  return (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
}

export function chaptersFromStarts(starts, totalPages) {
  return starts.map(({ page, title }, index) => ({
    firstPage: page, lastPage: (starts[index + 1]?.page ?? totalPages + 1) - 1, title,
  }));
}
