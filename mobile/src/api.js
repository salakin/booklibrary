import { API_BASE_URL } from '../config';

// Server enforces this as the largest page it will hand back in one request
// (`MAX_PAGE_SIZE` in api/main.py) — the chunk size `fetchBooks` below pages
// through internally to assemble the full list of books.
const MAX_LIMIT = 100;

function pageQuery(limit, offset) {
  return `limit=${limit}&offset=${offset}`;
}

// Both list endpoints answer with an envelope, not a bare array:
//   { items: [...], total, limit, offset, has_more }
async function fetchBooksPage({ offset = 0 } = {}) {
  const res = await fetch(`${API_BASE_URL}/api/books?${pageQuery(MAX_LIMIT, offset)}`);
  if (!res.ok) throw new Error('Failed to load books');
  return res.json();
}

// Every book. There are only a handful, so the Books screen wants them all
// up front; this walks the server's pages at its max page size and
// concatenates them into one flat array.
export async function fetchBooks() {
  let offset = 0;
  let items = [];
  for (;;) {
    const page = await fetchBooksPage({ offset });
    items = items.concat(page.items);
    offset += page.items.length;
    if (!page.has_more || page.items.length === 0) break;
  }
  return items;
}

// Admin-named book lists, shown as sections on the Books screen:
// [{ id, name, position, book_ids }], already in display order. An older
// backend without the route (404) simply has no lists.
export async function fetchLists() {
  const res = await fetch(`${API_BASE_URL}/api/lists`);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error('Failed to load lists');
  return res.json();
}

// One slice of a book's posts: `limit` posts starting at `offset`, optionally
// filtered by a search term. Resolves to { items, total, limit, offset,
// has_more }. The posts screen asks for 10 at a time as the user scrolls.
export async function fetchPostsChunk(bookId, search, offset = 0, limit = 10) {
  const query = search
    ? `${pageQuery(limit, offset)}&search=${encodeURIComponent(search)}`
    : pageQuery(limit, offset);
  const res = await fetch(`${API_BASE_URL}/api/books/${bookId}/posts?${query}`);
  if (!res.ok) throw new Error('Failed to load posts');
  return res.json();
}

// Admin-curated highlighted posts for the Books-screen slider. Uses the
// dedicated endpoint (newest first, server-side limited) instead of
// downloading every post. Throws on any non-2xx, including 404 from an older
// backend that doesn't have the route yet; callers treat that as "no slider".
export async function fetchHighlights(limit = 10) {
  const res = await fetch(`${API_BASE_URL}/api/posts/highlights?limit=${limit}`);
  if (!res.ok) throw new Error('Failed to load highlights');
  return res.json();
}

// Newest posts across every book, optionally filtered by a search term.
// Sliced here as well as limited server-side, so an older backend that
// ignores `limit` still yields the right number of rows.
async function fetchAllPosts(search, limit) {
  const params = [`limit=${limit}`];
  if (search) params.push(`search=${encodeURIComponent(search)}`);
  const res = await fetch(`${API_BASE_URL}/api/posts?${params.join('&')}`);
  if (!res.ok) throw new Error('Failed to load posts');
  const posts = await res.json();
  return posts.slice(0, limit);
}

export function fetchLatestPosts(limit = 30) {
  return fetchAllPosts(null, limit);
}

export function searchAllPosts(term, limit = 50) {
  return fetchAllPosts(term, limit);
}

// Render's free plan puts the server to sleep when it's idle, and the first
// request after that takes ~40s to wake it. Fired as soon as the app opens,
// so the wake-up overlaps with the Welcome screen instead of starting only
// when the Books screen asks for data. The response is deliberately ignored.
export function warmUpServer() {
  fetch(`${API_BASE_URL}/api/books?limit=1`).catch(() => {});
}
