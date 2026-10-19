import { useEffect, useRef, useState } from 'react';
import { LinearGradient } from 'expo-linear-gradient';
import {
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  ToastAndroid,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { FontAwesome } from '@expo/vector-icons';
import ScreenBackground from '../components/ScreenBackground';
import { isPostSaved, toggleSavedPost } from '../saved';
import { colors, fonts, spacing } from '../theme';

// How long the Copy button shows its "Copied" confirmation state before
// reverting, in milliseconds.
const COPY_FEEDBACK_MS = 1500;

// Android's Share intent rides the Binder IPC transaction, which has a
// combined ~1MB budget shared with everything else the OS is doing at that
// moment (not just this string) — long legal acts can run to tens of
// thousands of characters, so the text handed to the share sheet is capped
// well under that to reliably reach WhatsApp/Messenger/Facebook instead of
// silently failing. The clipboard has no such transaction limit, so "Copy"
// always copies the post in full.
const SHARE_BODY_LIMIT = 4000;

// WhatsApp/Telegram deep links carry the message as a percent-encoded query
// string, not a plain Binder extra — and this content is Bengali, where
// each character is multiple UTF-8 bytes and each byte becomes a 3-char
// "%XX" escape, so text can balloon to ~9x its length once encoded. Keep
// the pre-encoding text small so the resulting URL stays well inside what
// Android, browsers, and WhatsApp/Telegram's own servers reliably accept.
const DEEP_LINK_BODY_LIMIT = 800;

function buildFullText(post) {
  return `${post.title}\n\n${post.description ?? ''}`.trim();
}

function truncatedBody(description, limit, note) {
  if (!description || description.length <= limit) return description ?? '';
  return `${description.slice(0, limit).trim()}…\n\n(${note})`;
}

function buildShareText(post) {
  const body = truncatedBody(
    post.description,
    SHARE_BODY_LIMIT,
    'Text truncated — open the Law Business app to read it in full.'
  );
  return `${post.title}\n\n${body}`.trim();
}

function buildDeepLinkShareText(post) {
  const body = truncatedBody(
    post.description,
    DEEP_LINK_BODY_LIMIT,
    'truncated — open the Law Business app for the full text.'
  );
  return `${post.title}\n\n${body}`.trim();
}

// WhatsApp's web fallback (wa.me) genuinely pre-fills the message text for
// anyone without the app installed, no login required — verified by hand.
// Tries the app's own URL scheme first so the message lands directly in
// its composer; if the app isn't installed, falls back to that web URL.
async function openWithTextFallback(appUrl, webUrl) {
  try {
    const canOpenApp = await Linking.canOpenURL(appUrl);
    await Linking.openURL(canOpenApp ? appUrl : webUrl);
  } catch (err) {
    try {
      await Linking.openURL(webUrl);
    } catch (err2) {
      console.warn('Could not open share target:', err2);
    }
  }
}

// Copies the post to the clipboard and opens a plain web URL (home page,
// feed, etc — not a share flow) so the user can paste it themselves, with
// a toast explaining what happened.
async function copyThenOpenWeb(post, webUrl, appName) {
  await Clipboard.setStringAsync(buildFullText(post));
  if (Platform.OS === 'android') {
    ToastAndroid.show(`Post copied — paste it into ${appName}`, ToastAndroid.LONG);
  }
  try {
    await Linking.openURL(webUrl);
  } catch (err) {
    console.warn(`Could not open ${appName}:`, err);
  }
}

// Facebook and LinkedIn's share endpoints only accept a URL to scrape
// (Open Graph tags), not arbitrary prefilled text — and posts here have no
// public URL, since the content only exists behind the API/inside the app.
// Telegram's web share widget (t.me/share/url) is built around the same
// assumption — it expects a URL to attach the text to, and without one (or
// an already-logged-in Telegram Web session) it just bounces to Telegram's
// marketing homepage instead of a share dialog, so it can't be trusted to
// carry the text either. For all three, when the native app isn't
// installed, this copies the post to the clipboard and opens the app (or
// its website) so the user can paste it themselves, instead of a "share"
// that silently drops the text.
async function openAppOrCopyFallback(post, appUrl, webUrl, appName) {
  try {
    const canOpenApp = await Linking.canOpenURL(appUrl);
    if (canOpenApp) {
      await Linking.openURL(appUrl);
      return;
    }
  } catch (err) {
    console.warn(`${appName} deep link check failed:`, err);
  }
  await copyThenOpenWeb(post, webUrl, appName);
}

export default function PostDetailScreen({ route }) {
  const { post } = route.params;
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState(null); // null = closed
  const copyTimerRef = useRef(null);
  const moreButtonRef = useRef(null);
  const { width: screenWidth } = useWindowDimensions();

  // Opens the menu directly under the ⋮ button, right-aligned with it.
  function openMenu() {
    moreButtonRef.current?.measureInWindow((x, y, w, h) => {
      setMenuAnchor({ top: y + h + 6, right: Math.max(8, screenWidth - (x + w)) });
    });
  }

  function closeMenu() {
    setMenuAnchor(null);
  }

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let active = true;
    isPostSaved(post.id).then((value) => {
      if (active) setSaved(value);
    });
    return () => { active = false; };
  }, [post.id]);

  async function handleToggleSaved() {
    const nowSaved = await toggleSavedPost(post);
    setSaved(nowSaved);
    if (Platform.OS === 'android') {
      ToastAndroid.show(nowSaved ? 'Saved' : 'Removed from saved', ToastAndroid.SHORT);
    }
  }

  async function handleCopy() {
    await Clipboard.setStringAsync(buildFullText(post));
    if (Platform.OS === 'android') {
      ToastAndroid.show('Copied to clipboard', ToastAndroid.SHORT);
    }
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
  }

  async function handleShare() {
    try {
      // Share.share opens the native chooser (Facebook/WhatsApp/Messenger/
      // etc all register as targets); on Android the returned promise
      // resolves once the sheet is shown rather than waiting on the user's
      // choice, so a normal cancel never reaches the catch block below —
      // only a genuine failure (e.g. no share targets installed) does.
      await Share.share({ message: buildShareText(post) });
    } catch (err) {
      if (Platform.OS === 'android') {
        ToastAndroid.show('Could not open share sheet', ToastAndroid.SHORT);
      }
      console.warn('Share failed:', err);
    }
  }

  function handleWhatsApp() {
    const text = buildDeepLinkShareText(post);
    openWithTextFallback(
      `whatsapp://send?text=${encodeURIComponent(text)}`,
      `https://wa.me/?text=${encodeURIComponent(text)}`
    );
  }

  function handleTelegram() {
    const text = buildDeepLinkShareText(post);
    openAppOrCopyFallback(
      post,
      `tg://msg?text=${encodeURIComponent(text)}`,
      'https://telegram.org/',
      'Telegram'
    );
  }

  function handleFacebook() {
    openAppOrCopyFallback(post, 'fb://', 'https://www.facebook.com/', 'Facebook');
  }

  function handleLinkedIn() {
    openAppOrCopyFallback(post, 'linkedin://', 'https://www.linkedin.com/feed/', 'LinkedIn');
  }

  // Everything except Copy lives in the ⋮ menu: the post's own actions, a
  // divider, then the apps to share to.
  const menuItems = [
    { label: 'Share…', a11y: 'Share post', icon: 'share-alt', color: colors.magenta, onPress: handleShare },
    {
      label: saved ? 'Saved' : 'Save',
      a11y: saved ? 'Remove from saved posts' : 'Save post',
      icon: saved ? 'bookmark' : 'bookmark-o',
      color: colors.hero,
      onPress: handleToggleSaved,
    },
    { separator: true },
    { label: 'WhatsApp', a11y: 'Share to WhatsApp', icon: 'whatsapp', color: '#25D366', onPress: handleWhatsApp },
    { label: 'Telegram', a11y: 'Share to Telegram', icon: 'telegram', color: '#26A5E4', onPress: handleTelegram },
    { label: 'Facebook', a11y: 'Copy post and open Facebook', icon: 'facebook', color: '#1877F2', onPress: handleFacebook },
    { label: 'LinkedIn', a11y: 'Copy post and open LinkedIn', icon: 'linkedin', color: '#0A66C2', onPress: handleLinkedIn },
  ];

  function runMenuItem(item) {
    closeMenu();
    item.onPress();
  }

  return (
    <ScreenBackground>
      <ScrollView style={styles.container} contentContainerStyle={styles.content}>
        <Text style={styles.title} selectable>{post.title}</Text>
        <LinearGradient
          colors={colors.gradientUnderline}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={styles.underline}
        />
        <View style={styles.actionRow}>
          <TouchableOpacity
            style={styles.copyButton}
            activeOpacity={0.7}
            onPress={handleCopy}
            accessibilityRole="button"
            accessibilityLabel={copied ? 'Copied to clipboard' : 'Copy post text'}
          >
            <FontAwesome name={copied ? 'check' : 'copy'} size={18} color={copied ? colors.cyan : colors.purple} />
          </TouchableOpacity>
          <TouchableOpacity
            ref={moreButtonRef}
            collapsable={false}
            style={styles.moreButton}
            activeOpacity={0.7}
            hitSlop={4}
            onPress={openMenu}
            accessibilityRole="button"
            accessibilityLabel="More actions: share and save"
          >
            <FontAwesome name="ellipsis-v" size={20} color={colors.textPrimary} />
          </TouchableOpacity>
        </View>

        <Modal
          visible={menuAnchor !== null}
          transparent
          animationType="fade"
          statusBarTranslucent
          onRequestClose={closeMenu}
        >
          {/* Full-screen backdrop: a tap anywhere outside the menu closes it. */}
          <Pressable style={styles.backdrop} onPress={closeMenu} accessibilityLabel="Close menu">
            {menuAnchor && (
              <View style={[styles.menu, { top: menuAnchor.top, right: menuAnchor.right }]}>
                {menuItems.map((item) =>
                  item.separator ? (
                    <View key="separator" style={styles.menuSeparator} />
                  ) : (
                    <TouchableOpacity
                      key={item.label}
                      style={styles.menuItem}
                      activeOpacity={0.6}
                      onPress={() => runMenuItem(item)}
                      accessibilityRole="button"
                      accessibilityLabel={item.a11y}
                    >
                      <View style={styles.menuIcon}>
                        <FontAwesome name={item.icon} size={18} color={item.color} />
                      </View>
                      <Text style={styles.menuLabel}>{item.label}</Text>
                    </TouchableOpacity>
                  )
                )}
              </View>
            )}
          </Pressable>
        </Modal>

        <View style={styles.divider} />
        <Text style={styles.description} selectable>{post.description}</Text>
      </ScrollView>
    </ScreenBackground>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 20 },
  title: { fontSize: 24, fontFamily: fonts.heading, color: colors.textPrimary },
  underline: {
    width: 48,
    height: 4,
    borderRadius: 2,
    marginTop: 10,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  copyButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  moreButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(23, 35, 29, 0.18)' },
  menu: {
    position: 'absolute',
    minWidth: 190,
    paddingVertical: 6,
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
  },
  menuItem: { flexDirection: 'row', alignItems: 'center', minHeight: 46, paddingHorizontal: 14 },
  menuIcon: { width: 28, alignItems: 'center', marginRight: 12 },
  menuLabel: { fontSize: 16, fontFamily: fonts.body, color: colors.textPrimary },
  menuSeparator: { height: 1, backgroundColor: colors.surfaceBorder, marginVertical: 4 },
  divider: { height: 1, backgroundColor: colors.surfaceBorder, marginTop: 16, marginBottom: 16 },
  description: { fontSize: 17, fontFamily: fonts.bodyMedium, lineHeight: 25, color: colors.textPrimary },
});
