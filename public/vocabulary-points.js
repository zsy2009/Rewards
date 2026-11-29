export function languageAwards(firstPoints, learnedCount, newCount) {
  return Array.from({ length: newCount }, (_, index) =>
    firstPoints === 0 ? 0 : firstPoints + learnedCount + index);
}
