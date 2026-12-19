import React, { useEffect, useState } from 'react';
import { Platform, LogBox, View, AppState, StatusBar } from 'react-native';
import { LoadingIndicator } from '@/src/components/shared/LoadingIndicator';
import { Stack, useRouter, useSegments } from 'expo-router';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as SplashScreen from 'expo-splash-screen';
import * as Brightness from 'expo-brightness';
import { Image as ExpoImage } from 'expo-image';

import { isOnboardingComplete, setOnPreferencesChangedListener } from '@/src/userPreferences';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { setupNotificationChannel, registerBackgroundFetchAsync, isNotificationsEnabled } from '@/src/notifications';
import { registerForPushNotificationsAsync, syncPushTokenAndWatchlist } from '@/src/pushNotifications';
import { checkAndNotifyUpdate, UpdateCheckResult } from '@/src/updater';
import AppUpdateModal from '@/src/components/shared/AppUpdateModal';
import { ThemeProvider, useAppTheme } from '@/src/theme';
import { GradientBlur } from '@/src/components/shared/GradientBlur';
import { initDb, performMigration, getSavedItems, getAiEmbedding, insertAiEmbedding, pruneAiEmbeddings, addSavedItemsChangeListener, setOnSavedItemsChangedListener } from '@/src/database';
import { loadGlobalConfig, GLOBAL_CONFIG, fetchEmbeddingsBatch } from '@/src/tmdb';
import { CLOUD_SYNC_WATCHLIST_POLL_INTERVAL_MS, pollCloudChangesIfStale, prepareCloudSessionOnStartup, queueCloudMutation, setCloudSyncAutoFlushPaused } from '@/src/cloudSync';

// Disable non-critical warnings
LogBox.ignoreLogs([
  'Method readAsStringAsync imported from "expo-file-system" is deprecated',
  'ProgressBarAndroid has been extracted',
  'SafeAreaView has been deprecated',
  'Clipboard has been extracted',
  'PushNotificationIOS has been extracted',
]);
SplashScreen.preventAutoHideAsync();

// Must not exceed MAX_BATCH in watcher-api/api/embed.js — the server rejects
// (not truncates) larger arrays, which silently killed the whole backfill.
const EMBEDDING_BATCH_SIZE = 50;

const performAiBackgroundSync = async () => {
  if (!GLOBAL_CONFIG.aiEnabled) return;
  try {
    const watchlist = getSavedItems('watchlist');

    // Nothing to index. Bail out before pruning: an empty watchlist here usually
    // means the cloud snapshot has not loaded yet, not that everything was removed.
    if (watchlist.length === 0) return;

    // 0. Drop embeddings for items that left the watchlist. Removal, clear and
    // cloud restores all funnel through here, so no mutation hook is needed.
    pruneAiEmbeddings(watchlist.map((item: any) => Number(item.id)));

    const missingItems = [];

    // 1. Instantly scan for missing embeddings locally
    for (let i = 0; i < watchlist.length; i++) {
      if (!getAiEmbedding(watchlist[i].id)) {
        missingItems.push(watchlist[i]);
      }
    }

    // 2. Batch process missing items to dramatically reduce API requests
    const chunkSize = EMBEDDING_BATCH_SIZE;
    for (let i = 0; i < missingItems.length; i += chunkSize) {
      const chunk = missingItems.slice(i, i + chunkSize);

      const textsToEmbed = chunk.map((item: any) => {
        const title = item.title || item.name || '';
        const type = item.media_type || (item.first_air_date ? 'tv' : 'movie');
        let text = `Title: ${title}\nType: ${type}`;
        if (item.overview) text += `\nOverview: ${item.overview}`;
        return text;
      });

      const embeddings = await fetchEmbeddingsBatch(textsToEmbed);
      if (!embeddings) {
        console.warn(`[AiSync] embedding batch of ${chunk.length} failed; will retry next launch`);
      } else if (embeddings.length !== chunk.length) {
        console.warn(`[AiSync] embedding batch returned ${embeddings.length}/${chunk.length} vectors; skipping`);
      } else {
        chunk.forEach((item, index) => {
          insertAiEmbedding(item.id, embeddings[index]);
        });
      }

      if (i + chunkSize < missingItems.length) {
        await new Promise(res => setTimeout(res, 500));
      }
    }
  } catch (e) {
    console.log("Background AI Sync failed silently:", e);
  }
};

export default function RootLayout() {
  const router = useRouter();
  const segments = useSegments();
  const isPlayerRoute = segments.includes('player');

  const [isReady, setIsReady] = useState(false);
  const [databaseReady, setDatabaseReady] = useState(false);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);

  // App Update state
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [showUpdateModal, setShowUpdateModal] = useState(false);

  // Initialize Remote Push Notifications and listener
  useEffect(() => {
    if (!isReady || !databaseReady) return;
    (async () => {
      try {
        await setupNotificationChannel();
        // Register for remote push notifications (Expo Push Token) & initial sync
        await registerForPushNotificationsAsync();

        const enabled = await isNotificationsEnabled();
        if (enabled) {
          await registerBackgroundFetchAsync();
        }
      } catch (e) {
        console.log('Notification registration error:', e);
      }
    })();

    // Automatically sync push token and watchlist whenever changed (debounced)
    let pushSyncDebounceTimer: any = null;
    const triggerDebouncedPushSync = () => {
      if (pushSyncDebounceTimer) clearTimeout(pushSyncDebounceTimer);
      pushSyncDebounceTimer = setTimeout(() => {
        syncPushTokenAndWatchlist().catch((err) =>
          console.log('Watchlist push sync error:', err)
        );
      }, 4000);
    };

    const unsubscribeSaved = addSavedItemsChangeListener(triggerDebouncedPushSync);
    setOnPreferencesChangedListener(triggerDebouncedPushSync);

    const subscription = Notifications.addNotificationResponseReceivedListener(response => {
      const data: any = response?.notification?.request?.content?.data;
      if (data?.isAppUpdate) {
        if (data?.releaseInfo) {
          setUpdateResult(data.releaseInfo);
        } else if (data?.version) {
          setUpdateResult({
            updateAvailable: true,
            currentVersion: Constants.expoConfig?.version || '3.0.0',
            latestVersion: String(data.version),
            releaseName: data.releaseName || `The Watcher ${data.version}`,
            releaseNotes: 'Tap Download to install the latest build.',
            publishedAt: new Date().toISOString(),
            apkUrl: data.apkUrl || null,
            apkSize: 0,
          });
        }
        setShowUpdateModal(true);
      } else if (data?.mediaId) {
        const mediaType = data.mediaType || data.media_type || (data.first_air_date ? 'tv' : 'movie');
        router.push(`/movie/${data.mediaId}?media_type=${mediaType}`);
      } else if (typeof data?.url === 'string') {
        router.push(data.url as any);
      }
    });

    Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (response) {
          const data: any = response.notification.request.content.data;
          if (data?.mediaId) {
            const mediaType = data.mediaType || data.media_type || (data.first_air_date ? 'tv' : 'movie');
            router.push(`/movie/${data.mediaId}?media_type=${mediaType}`);
          } else if (typeof data?.url === 'string') {
            router.push(data.url as any);
          }
        }
      })
      .catch((error) => console.warn('Failed to handle initial notification:', error));

    const receivedSubscription = Notifications.addNotificationReceivedListener(notification => {
      const data: any = notification?.request?.content?.data;
      if (data?.eventId || data?.mediaId) {
        AsyncStorage.getItem('notifiedMediaIds').then(str => {
          const list: string[] = str ? JSON.parse(str) : [];
          const key = data.eventId || (data.releaseType ? `movie_${data.releaseType}_${data.mediaId}` : `item_${data.mediaId}`);
          if (!list.includes(key)) {
            list.push(key);
            AsyncStorage.setItem('notifiedMediaIds', JSON.stringify(list.slice(-500))).catch(() => {});
          }
        }).catch(() => {});
      }
    });

    return () => {
      subscription.remove();
      receivedSubscription.remove();
      unsubscribeSaved();
    };
  }, [router, isReady, databaseReady]);

  useEffect(() => {
    setCloudSyncAutoFlushPaused(isPlayerRoute);
  }, [isPlayerRoute]);

  useEffect(() => {
    if (!isReady || !databaseReady) return;

    const syncIfStale = () => {
      if (AppState.currentState === 'active') {
        void pollCloudChangesIfStale(CLOUD_SYNC_WATCHLIST_POLL_INTERVAL_MS);
      }
    };
    // Sync only when the app is opened or brought back to the foreground —
    // there is deliberately NO background interval here. The Watchlist tab
    // does its own focus-triggered poll, so a periodic timer would only be
    // extra idle-state traffic against the API.
    syncIfStale();
    const appStateSubscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        void pollCloudChangesIfStale(CLOUD_SYNC_WATCHLIST_POLL_INTERVAL_MS);
      }
    });

    return () => {
      appStateSubscription.remove();
    };
  }, [isReady, databaseReady]);

  // Check for app updates on launch
  useEffect(() => {
    if (!isReady) return;
    const checkUpdates = async () => {
      try {
        const update = await checkAndNotifyUpdate();
        if (update && update.updateAvailable) {
          setUpdateResult(update);
          setShowUpdateModal(true);
        }
      } catch (e) {
        console.log('Update check error on startup:', e);
      }
    };
    checkUpdates();
  }, [isReady]);

  useEffect(() => {
    (async () => {
      if (Platform.OS === 'android') {
        try {
          const { status } = await Brightness.getPermissionsAsync();
          if (status !== 'granted') {
            const { status: newStatus } = await Brightness.requestPermissionsAsync();
            if (newStatus !== 'granted') {
              console.log("Brightness permission denied");
            }
          }
        } catch (e) {
          console.log("Error requesting brightness permission:", e);
        }
      }
    })();
  }, []);

  useEffect(() => {
    async function initializeApp() {
      try {
        initDb();
        await performMigration();
        setDatabaseReady(true);
        // Non-blocking background config & sync so splash screen hides immediately
        loadGlobalConfig()
          .then(() => {
            if (GLOBAL_CONFIG.aiEnabled) {
              performAiBackgroundSync().catch(() => {});
            }
          })
          .catch(() => {});
        prepareCloudSessionOnStartup().catch((e) => console.warn('Cloud session warning:', e));
      } catch (e) {
        console.error('Database init failed:', e);
      }

      try {
        const complete = await isOnboardingComplete();
        setNeedsOnboarding(!complete);
      } catch (e) {
        setNeedsOnboarding(false);
      }
      setIsReady(true);
    }
    initializeApp();
  }, []);

  useEffect(() => {
    if (isReady) {
      SplashScreen.hideAsync();
    }
  }, [isReady]);

  

  // Release decoded native image cache to Android OS whenever app is backgrounded
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'background') {
        ExpoImage.clearMemoryCache().catch(() => {});
      }
    });
    return () => sub.remove();
  }, []);

  // Initial routing for first-time onboarding (only on cold start)
  const initialRedirectDone = React.useRef(false);
  useEffect(() => {
    if (!isReady || initialRedirectDone.current) return;
    initialRedirectDone.current = true;

    if (needsOnboarding) {
      router.replace('/onboarding');
    }
  }, [needsOnboarding, isReady]);

  if (!isReady) {
    return (
      <View style={{ flex: 1, backgroundColor: '#000', justifyContent: 'center', alignItems: 'center' }}>
        <LoadingIndicator size="large" />
      </View>
    );
  }

  return (
    <ThemeProvider>
      <RootNavigator
        showUpdateModal={showUpdateModal}
        setShowUpdateModal={setShowUpdateModal}
        updateResult={updateResult}
      />
    </ThemeProvider>
  );
}

function RootNavigator({ showUpdateModal, setShowUpdateModal, updateResult }: any) {
  const { colors, isDark } = useAppTheme();

  return (
    <SafeAreaProvider style={{ flex: 1, backgroundColor: colors.background }}>
      <StatusBar
        translucent
        barStyle={isDark ? 'light-content' : 'dark-content'}
        backgroundColor="transparent"
      />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
          animationDuration: 280,
          gestureEnabled: true,
          fullScreenGestureEnabled: true,
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="onboarding" options={{ headerShown: false, presentation: 'fullScreenModal', animation: 'fade' }} />
        <Stack.Screen
          name="player"
          options={{
            presentation: 'fullScreenModal',
            animation: 'slide_from_bottom',
            headerShown: false,
            statusBarHidden: true,
            navigationBarHidden: true,
          }}
        />
        <Stack.Screen name="stats" options={{ presentation: 'card', animation: 'slide_from_right' }} />
        <Stack.Screen name="movie/[id]" options={{ presentation: 'card' }} />
        <Stack.Screen name="cast/[id]" options={{ presentation: 'card' }} />
        <Stack.Screen name="collection/[id]" options={{ presentation: 'card' }} />
        <Stack.Screen name="viewall" options={{ presentation: 'card' }} />
      </Stack>

      {/* Inside SafeAreaProvider so the insets are real */}
      <ScreenEdgeFades />

      <AppUpdateModal
        visible={showUpdateModal}
        onClose={() => setShowUpdateModal(false)}
        updateResult={updateResult}
      />
    </SafeAreaProvider>
  );
}

/**
 * Soft edge fades for screens without their own top blur. Tabs and the
 * movie/cast/collection detail screens own a blur target; the player hides the
 * status bar. A root blur target would nest the tab target and cause Dimezis
 * recursion, so the shared fade is scrim-only.
 */
function ScreenEdgeFades() {
  const insets = useSafeAreaInsets();
  const segments = useSegments();
  const route = segments[0] as string | undefined;
  const hasLocalTopFade =
    route === '(tabs)' ||
    route === 'movie' ||
    route === 'cast' ||
    route === 'collection' ||
    route === 'player';
  const hideBottomFade =
    route === '(tabs)' ||
    route === 'movie' ||
    route === 'player' ||
    route === 'onboarding';

  if (hasLocalTopFade && hideBottomFade) return null;

  return (
    <>
      {!hasLocalTopFade ? (
        <GradientBlur position="top" height={insets.top + 22} intensity={60} />
      ) : null}
      {!hideBottomFade ? (
        <GradientBlur position="bottom" height={insets.bottom + 24} intensity={60} />
      ) : null}
    </>
  );
}
