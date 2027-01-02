// What the sources are about: a fixed list, for the admin to choose from, so that there is one word for
// each thing. A source has up to three. The apps get the names from here with the sources, so a new one
// needs no new app. Names are as in a hashtag: no spaces.
export const TOPICS = {
  news: { en: 'news', el: 'ειδήσεις' },
  politics: { en: 'politics', el: 'πολιτική' },
  economy: { en: 'economy', el: 'οικονομία' },
  world: { en: 'world', el: 'διεθνή' },
  culture: { en: 'culture', el: 'πολιτισμός' },
  science: { en: 'science', el: 'επιστήμη' },
  technology: { en: 'technology', el: 'τεχνολογία' },
  history: { en: 'history', el: 'ιστορία' },
  music: { en: 'music', el: 'μουσική' },
  books: { en: 'books', el: 'βιβλία' },
  satire: { en: 'satire', el: 'σάτιρα' },
  investigations: { en: 'investigations', el: 'έρευνα' },
  sports: { en: 'sports', el: 'αθλητικά' },
  lifestyle: { en: 'lifestyle', el: 'lifestyle' },
  long_reads: { en: 'long_reads', el: 'μεγάλα_άρθρα' },
};
export const TOPIC_MAX = 3;

/** Those of a list that there are, once each, no more than three. */
export const cleanTopics = (list) => (Array.isArray(list) ? [...new Set(list)].filter((id) => typeof id === 'string' && Object.hasOwn(TOPICS, id)).slice(0, TOPIC_MAX) : []);
/** With their names: [{ id, en, el }]. */
export const withNames = (ids) => cleanTopics(ids).map((id) => ({ id, ...TOPICS[id] }));
