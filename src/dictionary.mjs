import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export const languages = Object.freeze({
  de: '德语', en: '英语', fr: '法语', es: '西班牙语', ja: '日语', ko: '韩语',
  ru: '俄语', it: '意大利语', pt: '葡萄牙语', nl: '荷兰语', zh: '中文',
});
export const dictionaryDirectory = fileURLToPath(new URL('../data/dictionaries/', import.meta.url));
export const dictionaryPairs = [
  ...Object.keys(languages).filter((language) => language !== 'en')
    .flatMap((language) => [`${language}-en`, `en-${language}`]),
  'de-zh', 'zh-de',
];

export function normalizeWord(value) {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

const everyday = [
  { de: 'Danke', en: 'Thank you', zh: '谢谢', fr: 'Merci', es: 'Gracias', ja: 'ありがとう', ko: '감사합니다', ru: 'Спасибо', it: 'Grazie', pt: 'Obrigado', nl: 'Bedankt' },
  { de: 'Hallo', en: 'Hello', zh: '你好', fr: 'Bonjour', es: 'Hola', ja: 'こんにちは', ko: '안녕하세요', ru: 'Здравствуйте', it: 'Ciao', pt: 'Olá', nl: 'Hallo' },
  { de: 'Guten Morgen', en: 'Good morning', zh: '早上好', fr: 'Bonjour', es: 'Buenos días', ja: 'おはようございます', ko: '좋은 아침', ru: 'Доброе утро', it: 'Buongiorno', pt: 'Bom dia', nl: 'Goedemorgen' },
  { de: 'Auf Wiedersehen', en: 'Goodbye', zh: '再见', fr: 'Au revoir', es: 'Adiós', ja: 'さようなら', ko: '안녕히 가세요', ru: 'До свидания', it: 'Arrivederci', pt: 'Até logo', nl: 'Tot ziens' },
  { de: 'Entschuldigung', en: 'Excuse me', zh: '打扰一下', fr: 'Excusez-moi', es: 'Perdón', ja: 'すみません', ko: '실례합니다', ru: 'Извините', it: 'Mi scusi', pt: 'Com licença', nl: 'Pardon' },
  { de: 'Ja', en: 'Yes', zh: '是', fr: 'Oui', es: 'Sí', ja: 'はい', ko: '네', ru: 'Да', it: 'Sì', pt: 'Sim', nl: 'Ja' },
  { de: 'Nein', en: 'No', zh: '不', fr: 'Non', es: 'No', ja: 'いいえ', ko: '아니요', ru: 'Нет', it: 'No', pt: 'Não', nl: 'Nee' },
];

function uniqueWords(values) {
  const words = new Map();
  for (const value of values) {
    const word = value.trim();
    const key = normalizeWord(word);
    if (key && word.length <= 120 && !words.has(key)) words.set(key, word);
  }
  return [...words.values()].slice(0, 8);
}

export function openDictionary() {
  const databases = new Map();
  function pair(source, target) {
    const code = `${source}-${target}`;
    if (!dictionaryPairs.includes(code)) return undefined;
    if (!databases.has(code)) {
      const path = join(dictionaryDirectory, code + '.sqlite3');
      if (!existsSync(path)) return undefined;
      const db = new DatabaseSync(path, { readOnly: true });
      databases.set(code, {
        db,
        exact: db.prepare('SELECT term, translations FROM words WHERE term_key = ? ORDER BY rank DESC LIMIT 6'),
        prefix: db.prepare('SELECT term, rank FROM words WHERE term_key >= ? AND term_key < ? ORDER BY rank DESC, term LIMIT 8'),
      });
    }
    return databases.get(code);
  }

  function direct(source, target, word) {
    return pair(source, target)?.exact.all(normalizeWord(word)) ?? [];
  }

  function entry(source, word, targets) {
    const common = everyday.find((item) => normalizeWord(item[source]) === normalizeWord(word));
    const pivot = source === 'en' ? [word]
      : uniqueWords(direct(source, 'en', word).flatMap(({ translations }) => translations.split(' | ')));
    const translations = {};
    for (const language of targets) {
      const fromSource = direct(source, language, word).flatMap((row) => row.translations.split(' | '));
      const fromEnglish = fromSource.length || language === 'en' || source === 'en' ? []
        : pivot.slice(0, 3).flatMap((english) => direct('en', language, english)
          .flatMap((row) => row.translations.split(' | ')));
      const options = uniqueWords([...(common ? [common[language]] : []), ...fromSource, ...fromEnglish]);
      if (options.length) translations[language] = options;
    }
    return { word: common?.[source] ?? word, translations };
  }

  return {
    lookup(source, word, targets) {
      const key = normalizeWord(word);
      if (!key) return { exact: false, matches: [] };
      const exact = entry(source, word, targets);
      const bases = [...new Set(source === 'en' ? ['zh', 'de', ...targets] : ['en', ...targets])];
      if (Object.keys(exact.translations).length || everyday.some((item) => normalizeWord(item[source]) === key)
          || bases.some((target) => direct(source, target, word).length)) return { exact: true, matches: [exact] };

      const completions = uniqueWords([
        ...everyday.map((item) => item[source]).filter((item) => normalizeWord(item).startsWith(key)),
        ...new Set(bases.flatMap((target) => pair(source, target)?.prefix.all(key, key + '\u{10ffff}').map(({ term }) => term) ?? [])),
      ]).filter((term) => normalizeWord(term) !== key).slice(0, 6);
      return { exact: false, matches: completions.map((word) => entry(source, word, targets)) };
    },
    close() {
      for (const { db } of databases.values()) db.close();
      databases.clear();
    },
  };
}
