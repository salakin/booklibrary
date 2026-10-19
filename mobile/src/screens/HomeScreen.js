import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { fetchPostsChunk } from '../api';
import { getCachedPosts, setCachedPosts } from '../cache';
import ScreenBackground from '../components/ScreenBackground';
import Button from '../components/Button';
import OfflineBanner from '../components/OfflineBanner';
import PostRow from '../components/PostRow';
import { colors, fonts, radii } from '../theme';

const SEARCH_DEBOUNCE_MS = 400;
// Posts shown (and fetched) per step: 10 on open, then 10 more each time the
// user reaches the bottom.
const CHUNK = 10;
// The server's largest page; used to catch up in one request below.
const MAX_REQUEST = 100;

// Offline search: the same substring match the server does, run against the
// posts saved on the device.
function filterPosts(list, term) {
  if (!term) return list;
  const lower = term.toLowerCase();
  return list.filter(
    (post) =>
      post.title?.toLowerCase().includes(lower) ||
      post.description?.toLowerCase().includes(lower)
  );
}

const byPosition = (a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id;

// Fresh copies replace saved ones with the same id; everything else saved is
// kept, so a partly scrolled book never shrinks the saved copy.
function mergeById(saved, fresh) {
  const map = new Map(saved.map((p) => [p.id, p]));
  fresh.forEach((p) => map.set(p.id, p));
  return [...map.values()].sort(byPosition);
}

export default function HomeScreen({ navigation, route }) {
  const { bookId } = route.params;
  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(null);
  const [isOffline, setIsOffline] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const hasMounted = useRef(false);
  const debouncedQueryRef = useRef('');
  const isConnectedRef = useRef(true);

  // Everything known on the device for this book (search-less): the saved
  // copy or the bundled snapshot, topped up by live loads. It is what the
  // list shows before the server answers, and the offline search source.
  const savedRef = useRef([]);
  // 'local': paging through a list already on the device (instant, no
  // network). 'live': paging through the server, 10 at a time.
  const modeRef = useRef('local');
  const localViewRef = useRef([]); // the local list being paged (maybe search-filtered)
  const shownRef = useRef(0); // rows currently on screen
  const liveRef = useRef({ items: [], offset: 0, hasMore: false, term: '' });
  const requestRef = useRef(0); // bumped by every fresh load; stale replies are dropped
  const loadingMoreRef = useRef(false);

  useEffect(() => {
    debouncedQueryRef.current = debouncedQuery;
  }, [debouncedQuery]);

  useEffect(() => {
    NetInfo.fetch().then((state) => {
      isConnectedRef.current = state.isConnected === true && state.isInternetReachable !== false;
    });
  }, []);

  // Debounce the raw input so we don't fire a request on every keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  function show(list) {
    shownRef.current = list.length;
    setPosts(list);
  }

  // Page through a list that is already on the device.
  function showLocal(view, count) {
    modeRef.current = 'local';
    localViewRef.current = view;
    show(view.slice(0, count));
  }

  // Keep the saved copy current without ever shrinking it: a finished load
  // (the server said there's no more) replaces it exactly; a partial one is
  // merged in.
  function persist(items, complete) {
    const next = complete ? items : mergeById(savedRef.current, items);
    savedRef.current = next;
    setCachedPosts(bookId, next);
  }

  // Loads the first chunk for `term` from the server and shows it. Used on
  // open, on every search change, on pull-to-refresh and on reconnect.
  // `catchUp`: on open the user may already have scrolled the saved list
  // while the server was waking up; fetch enough that the live list is at
  // least as long, so it doesn't shrink under them.
  const loadFirst = useCallback(async (query, { catchUp = false } = {}) => {
    const term = query || '';
    const requestId = ++requestRef.current;

    if (!isConnectedRef.current) {
      setIsOffline(true);
      showLocal(filterPosts(savedRef.current, term), CHUNK);
      setError(savedRef.current.length === 0 ? 'No internet connection and no saved data yet.' : null);
      return;
    }

    // While the server is still answering for the first time, preview a
    // search against what's on the device instead of an unchanged list.
    if (term && modeRef.current === 'local' && savedRef.current.length > 0) {
      showLocal(filterPosts(savedRef.current, term), CHUNK);
    }

    try {
      let page = await fetchPostsChunk(bookId, term, 0, CHUNK);
      let items = page.items;
      let offset = page.items.length;
      let hasMore = page.has_more;
      while (catchUp && hasMore && items.length < shownRef.current) {
        const want = Math.min(MAX_REQUEST, Math.ceil((shownRef.current - items.length) / CHUNK) * CHUNK);
        page = await fetchPostsChunk(bookId, term, offset, want);
        items = items.concat(page.items);
        offset += page.items.length;
        hasMore = page.has_more;
      }
      if (requestId !== requestRef.current) return;
      modeRef.current = 'live';
      liveRef.current = { items, offset, hasMore, term };
      show(items);
      setError(null);
      setIsOffline(false);
      if (!term) persist(items, !hasMore);
    } catch (err) {
      if (requestId !== requestRef.current) return;
      // Offline, timed out, or a server error: keep what the device has
      // instead of a hard error, as long as there is something to show.
      setIsOffline(true);
      if (savedRef.current.length > 0) {
        if (term) showLocal(filterPosts(savedRef.current, term), CHUNK);
        setError(null);
      } else {
        setError(err.message || 'Something went wrong');
      }
    }
  }, [bookId]);

  // The next 10 posts, when the user reaches the bottom of the list.
  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current) return;

    if (modeRef.current === 'local') {
      const view = localViewRef.current;
      if (shownRef.current < view.length) show(view.slice(0, shownRef.current + CHUNK));
      return;
    }

    const live = liveRef.current;
    if (!live.hasMore) return;
    const requestId = requestRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const page = await fetchPostsChunk(bookId, live.term, live.offset, CHUNK);
      if (requestId !== requestRef.current) return;
      const seen = new Set(live.items.map((p) => p.id));
      const items = live.items.concat(page.items.filter((p) => !seen.has(p.id)));
      liveRef.current = { items, offset: live.offset + page.items.length, hasMore: page.has_more, term: live.term };
      show(items);
      if (!live.term) persist(items, !page.has_more);
    } catch {
      // Keep what's on screen; reaching the bottom again tries again.
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [bookId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const saved = (await getCachedPosts(bookId)) || [];
      if (cancelled) return;
      savedRef.current = saved;
      if (saved.length > 0) {
        showLocal(saved, CHUNK);
        setLoading(false);
      }
      await loadFirst(debouncedQuery, { catchUp: true });
      if (!cancelled) {
        setLoading(false);
        hasMounted.current = true;
      }
    })();
    return () => {
      cancelled = true;
    };
    // Only the very first run should show the full-screen loader; later
    // reruns (triggered by debouncedQuery changes) use `searching` instead.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId]);

  useEffect(() => {
    // Skip the initial mount (already handled by the effect above).
    if (!hasMounted.current) return;
    setSearching(true);
    loadFirst(debouncedQuery).finally(() => setSearching(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQuery]);

  // Auto-refresh the moment connectivity comes back, no user action needed.
  useEffect(() => {
    let wasOffline = false;
    const unsubscribe = NetInfo.addEventListener((state) => {
      const connected = state.isConnected === true && state.isInternetReachable !== false;
      isConnectedRef.current = connected;
      if (!connected) {
        wasOffline = true;
      } else if (wasOffline) {
        wasOffline = false;
        loadFirst(debouncedQueryRef.current);
      }
    });
    return () => unsubscribe();
  }, [loadFirst]);

  async function onRefresh() {
    setRefreshing(true);
    await loadFirst(debouncedQuery);
    setRefreshing(false);
  }

  const isSearchActive = debouncedQuery.length > 0;

  const searchBar = (
    <View style={styles.searchWrap}>
      <Text style={styles.searchIcon}>🔍</Text>
      <TextInput
        style={styles.searchInput}
        placeholder="Search by title..."
        placeholderTextColor={colors.textMuted}
        value={searchQuery}
        onChangeText={setSearchQuery}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        clearButtonMode="while-editing"
      />
      {searching && <ActivityIndicator size="small" color={colors.accent} />}
      {!searching && searchQuery.length > 0 && (
        <TouchableOpacity onPress={() => setSearchQuery('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Text style={styles.clearIcon}>✕</Text>
        </TouchableOpacity>
      )}
    </View>
  );

  if (loading) {
    return (
      <ScreenBackground style={styles.center}>
        <ActivityIndicator size="large" color={colors.accent} />
      </ScreenBackground>
    );
  }

  if (error) {
    return (
      <ScreenBackground style={styles.container}>
        {searchBar}
        <View style={styles.center}>
          <Text style={styles.errorText}>Couldn't load posts.</Text>
          <Text style={styles.errorDetail}>{error}</Text>
          <Button onPress={() => { setLoading(true); loadFirst(debouncedQuery).finally(() => setLoading(false)); }}>
            Retry
          </Button>
        </View>
      </ScreenBackground>
    );
  }

  return (
    <ScreenBackground style={styles.container}>
      {searchBar}
      {isOffline && <OfflineBanner />}
      <FlatList
        contentContainerStyle={posts.length === 0 ? styles.emptyContainer : styles.list}
        data={posts}
        keyExtractor={(item) => String(item.id)}
        onEndReached={loadMore}
        onEndReachedThreshold={0.6}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
        ListFooterComponent={
          loadingMore ? <ActivityIndicator style={styles.footer} size="small" color={colors.accent} /> : null
        }
        ListEmptyComponent={
          <View style={styles.center}>
            {isSearchActive ? (
              <>
                <Text style={styles.emptyText}>No posts found for "{debouncedQuery}".</Text>
                <Text style={styles.emptyDetail}>Try a different title or keyword.</Text>
              </>
            ) : (
              <>
                <Text style={styles.emptyText}>No posts yet.</Text>
                <Text style={styles.emptyDetail}>Create one from the admin panel to see it here.</Text>
              </>
            )}
          </View>
        }
        renderItem={({ item, index }) => (
          <PostRow
            post={item}
            index={index}
            onPress={() => navigation.navigate('PostDetail', { post: item })}
          />
        )}
      />
    </ScreenBackground>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    marginHorizontal: 12,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.md,
  },
  searchIcon: { fontSize: 16, marginRight: 8 },
  searchInput: { flex: 1, fontSize: 16, fontFamily: fonts.bodyMedium, color: colors.textPrimary, paddingVertical: 2 },
  clearIcon: { fontSize: 16, color: colors.textMuted, paddingHorizontal: 4 },
  list: { padding: 12 },
  footer: { paddingVertical: 16 },
  emptyContainer: { flexGrow: 1, justifyContent: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  errorText: { fontSize: 16, fontFamily: fonts.body, color: colors.danger, marginBottom: 6 },
  errorDetail: { fontSize: 14, fontFamily: fonts.bodyMedium, color: colors.textSecondary, textAlign: 'center', marginBottom: 16 },
  emptyText: { fontSize: 16, fontFamily: fonts.body, color: colors.textPrimary, marginBottom: 4 },
  emptyDetail: { fontSize: 14, fontFamily: fonts.bodyMedium, color: colors.textSecondary },
});
