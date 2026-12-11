// Last-known-good local cache for offline support, with a bundled snapshot
// as the starting point. Each getter returns whatever the app last fetched
// successfully (AsyncStorage, JSON-serialized, no expiry); if nothing has
// been fetched yet (first launch after install), it falls back to the
// snapshot shipped inside the app (src/seed.json), so the first screen has
// real content immediately instead of a spinner while the server wakes up.
// The snapshot only matters until the first successful live fetch overwrites
// the cache. Refresh it before building an APK — see CLAUDE.md.
import AsyncStorage from '@react-native-async-storage/async-storage';

const BOOKS_KEY = 'cache:books';
const LISTS_KEY = 'cache:lists';
const HIGHLIGHTS_KEY = 'cache:highlights';
const LATEST_KEY = 'cache:latest';
const postsKey = (bookId) => `cache:posts:${bookId}`;

async function readJSON(key) {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    // Corrupt/unavailable storage should behave like "no cache", not crash.
    return null;
  }
}

async function writeJSON(key, value) {
  try {
    await AsyncStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Best-effort — a failed cache write shouldn't break the live data path.
  }
}

// Parsed on first use rather than at startup, and only if the cache misses.
let seed;
function getSeed() {
  if (seed === undefined) {
    try {
      seed = require('./seed.json');
    } catch {
      seed = { books: [], posts: [] };
    }
  }
  return seed;
}

// Same orderings the API uses, so seeded and live lists look the same.
const byPosition = (a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id;
const newestFirst = (a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id;

const seededBooks = () => [...getSeed().books].sort(byPosition);
const seededPosts = (bookId) => getSeed().posts.filter((p) => p.book_id === bookId).sort(byPosition);
const seededHighlights = () => getSeed().posts.filter((p) => p.is_highlighted).sort(newestFirst).slice(0, 10);
const seededLatest = () => [...getSeed().posts].sort(newestFirst).slice(0, 30);

async function cachedOrSeeded(key, fromSeed) {
  const cached = await readJSON(key);
  if (cached !== null) return cached;
  const fallback = fromSeed();
  return fallback.length > 0 ? fallback : null;
}

export function getCachedBooks() {
  return cachedOrSeeded(BOOKS_KEY, seededBooks);
}

export function setCachedBooks(books) {
  return writeJSON(BOOKS_KEY, books);
}

export function getCachedLists() {
  return cachedOrSeeded(LISTS_KEY, () => [...(getSeed().lists ?? [])].sort(byPosition));
}

export function setCachedLists(lists) {
  return writeJSON(LISTS_KEY, lists);
}

export function getCachedPosts(bookId) {
  return cachedOrSeeded(postsKey(bookId), () => seededPosts(bookId));
}

export function setCachedPosts(bookId, posts) {
  return writeJSON(postsKey(bookId), posts);
}

export function getCachedHighlights() {
  return cachedOrSeeded(HIGHLIGHTS_KEY, seededHighlights);
}

export function setCachedHighlights(posts) {
  return writeJSON(HIGHLIGHTS_KEY, posts);
}

export function getCachedLatest() {
  return cachedOrSeeded(LATEST_KEY, seededLatest);
}

export function setCachedLatest(posts) {
  return writeJSON(LATEST_KEY, posts);
}
