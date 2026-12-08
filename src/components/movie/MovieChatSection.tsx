import React, { useState, useRef, useCallback, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Platform,
  Keyboard,
  DeviceEventEmitter,
} from 'react-native';
import { LoadingIndicator } from '../shared/LoadingIndicator';
import { Ionicons, Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import FormattedMarkdownText from '../aichat/FormattedMarkdownText';
import { LANGUAGE_OPTIONS } from '../../userPreferences';
import { useAppTheme, ACCENT_COLOR } from '../../theme';
import { GLOBAL_CONFIG } from '../../tmdb';
import { getApiAuthHeaders } from '../../apiAuth';
import {
  buildDetailMediaKey,
  clearDetailChat,
  DetailChatMessage,
  getDetailChat,
  saveDetailChat,
} from '../../chatStorage';

interface MovieChatSectionProps {
  movie: any;
  releaseYear?: string | number;
  directors: any[];
  genres: any[];
  isAmbientActive?: boolean;
}

const C = {
  bg: '#0A0A0B',
  surface: '#141416',
  surface2: '#1C1C20',
  white: '#FAFAFA',
  text: '#E8E8EA',
  muted: '#7A7A82',
  mutedSoft: '#9B9BA3',
  red: '#E50914',
  ai: '#C9A9FF',
};

export const MovieChatSection: React.FC<MovieChatSectionProps> = ({
  movie,
  releaseYear,
  directors,
  genres,
  isAmbientActive,
}) => {
  const { colors, isDark } = useAppTheme();
  const [messages, setMessages] = useState<DetailChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [chatError, setChatError] = useState<{ message: string; retryText: string } | null>(null);
  const scrollRef = useRef<any>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  const resolvedMediaType =
    movie?.media_type === 'tv' || (!movie?.release_date && Boolean(movie?.first_air_date))
      ? 'tv'
      : 'movie';
  const mediaKey = movie?.id ? buildDetailMediaKey(resolvedMediaType, movie.id) : '';

  const scheduleScrollToEnd = useCallback((animated = true) => {
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    requestAnimationFrame(() => {
      scrollRef.current?.scrollToEnd({ animated });
    });
    scrollTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) {
        scrollRef.current?.scrollToEnd({ animated });
      }
    }, 90);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortControllerRef.current?.abort();
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    };
  }, []);

  // Load persisted messages for this title & listen for remote cloud sync updates
  useEffect(() => {
    setChatError(null);
    if (!movie?.id) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    const loadSaved = async () => {
      const saved = await getDetailChat(resolvedMediaType, movie.id);
      if (!cancelled && isMountedRef.current) {
        setMessages(saved?.messages || []);
      }
    };
    void loadSaved();
    const sub = DeviceEventEmitter.addListener('watcher_ai_chat_synced', () => {
      void loadSaved();
    });
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, [movie?.id, resolvedMediaType, mediaKey]);

  // Keep chat scrolled to latest message when history loads, user sends, or AI replies
  useEffect(() => {
    if (messages.length > 0 || loading) {
      scheduleScrollToEnd(true);
    }
  }, [messages.length, loading, scheduleScrollToEnd]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const evt = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const sub = Keyboard.addListener(evt, () => {
      if (messages.length > 0) scheduleScrollToEnd(true);
    });
    return () => sub.remove();
  }, [messages.length, scheduleScrollToEnd]);

  const persistMessages = useCallback(
    async (nextMessages: DetailChatMessage[]) => {
      if (!movie?.id) return;
      await saveDetailChat({
        mediaId: Number(movie.id),
        mediaType: resolvedMediaType,
        title: movie.title || movie.name || '',
        posterPath: movie.poster_path || null,
        messages: nextMessages,
      });
    },
    [movie?.id, movie?.title, movie?.name, movie?.poster_path, resolvedMediaType],
  );

  const handleClearChat = useCallback(async () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setLoading(false);
    setChatError(null);
    setMessages([]);
    if (movie?.id) {
      await clearDetailChat({
        mediaId: Number(movie.id),
        mediaType: resolvedMediaType,
        title: movie.title || movie.name || '',
        posterPath: movie.poster_path || null,
      });
    }
  }, [movie?.id, movie?.title, movie?.name, movie?.poster_path, resolvedMediaType]);

  const sendMessage = useCallback(async (customText?: string, isRetry = false) => {
    const text = (customText || input).trim();
    if (!text || loading || !movie) return;

    if (!customText) setInput('');
    setChatError(null);

    const lastMsg = messages[messages.length - 1];
    const shouldAppendUser = !(isRetry && lastMsg?.role === 'user' && lastMsg.text.trim() === text);
    const now = Date.now();
    const userMsg: DetailChatMessage = {
      id: `${now}-u`,
      role: 'user',
      text,
      timestamp: now,
    };
    const priorHistory = (shouldAppendUser ? messages : messages.slice(0, -1)).slice(-8);
    const newHistory = shouldAppendUser ? [...messages, userMsg] : messages;
    if (shouldAppendUser) {
      setMessages(newHistory);
      void persistMessages(newHistory);
    }
    setLoading(true);
    scheduleScrollToEnd(true);

    try {
      const origLangInfo = LANGUAGE_OPTIONS.find((l) => l.code === movie.original_language);
      const origLangLabel = origLangInfo
        ? origLangInfo.label
        : movie.spoken_languages?.[0]?.english_name || movie.original_language || '';
      const countryLabel =
        movie.production_countries?.[0]?.name ||
        (movie.origin_country?.length > 0 ? movie.origin_country[0] : '');

      const authHeaders = await getApiAuthHeaders();
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const timeoutId = setTimeout(() => controller.abort(), 25000);
      let response: Response;
      try {
        response = await fetch('https://watcher-api-rho.vercel.app/api/gemini', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders,
          },
          signal: controller.signal,
          body: JSON.stringify({
            action: 'movie_chat',
            message: text,
            movieContext: {
              title: movie.title || movie.name,
              year: releaseYear,
              mediaType: resolvedMediaType,
              originalLanguage: origLangLabel,
              country: countryLabel,
              directors: directors.map((d: any) => d.name).join(', '),
              cast: (movie.cast || []).slice(0, 6).map((c: any) => c.name).join(', '),
              genres: genres.map((g: any) => g.name).join(', '),
              rating: movie.vote_average ? movie.vote_average.toFixed(1) : undefined,
              certification: movie.certification,
              overview: movie.overview,
            },
            history: priorHistory,
            timezone,
            customApiKey: GLOBAL_CONFIG.customApiKey,
          }),
        });
      } finally {
        clearTimeout(timeoutId);
      }

      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(data?.error || `HTTP ${response.status}`);
      }

      if (!isMountedRef.current) return;
      const rawResult = data?.result;
      const extractedText =
        typeof rawResult === 'string'
          ? rawResult.trim()
          : typeof rawResult?.text === 'string'
            ? rawResult.text.trim()
            : '';

      if (!extractedText) {
        throw new Error(data?.error || 'Empty AI response');
      }

      const botTs = Date.now();
      const updated = [
        ...newHistory,
        { id: `${botTs}-a`, role: 'assistant' as const, text: extractedText, timestamp: botTs },
      ];
      setMessages(updated);
      void persistMessages(updated);
    } catch (err: any) {
      if (!isMountedRef.current) return;
      if (err?.name === 'AbortError' && !abortControllerRef.current) return;
      const errorMsg =
        err?.name === 'AbortError'
          ? 'Request timed out. Please try again.'
          : err?.message && !String(err.message).startsWith('HTTP ')
            ? String(err.message)
            : 'Error connecting to AI. Please try again.';
      setChatError({ message: errorMsg, retryText: text });
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
        scheduleScrollToEnd(true);
      }
    }
  }, [input, loading, movie, messages, releaseYear, resolvedMediaType, directors, genres, persistMessages, scheduleScrollToEnd]);

  return (
    <View style={styles.container}>
      {messages.length === 0 ? (
        <View style={styles.emptyContainer}>
          <MaterialCommunityIcons name="robot-happy-outline" size={26} color={isAmbientActive ? '#FFFFFF' : colors.primary} />
          <Text style={[styles.greetingText, { color: isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : colors.textSecondary }]}>
            Ask anything about <Text style={{ color: isAmbientActive ? '#FFFFFF' : colors.text, fontWeight: '700' }}>{movie.title || movie.name}</Text>
          </Text>
          <Text style={[styles.subGreetingText, { color: isAmbientActive ? 'rgba(255, 255, 255, 0.50)' : colors.textSecondary }]}>
            Plot insights, director analysis, character motives, themes, and trivia.
          </Text>
          <View style={styles.chipsContainer}>
            {[
              '💡 What are the core themes?',
              '🎬 Director vision & style',
              '🎭 Cast performance highlights',
              '❓ Age rating & suitability',
            ].map((chip) => (
              <TouchableOpacity
                key={chip}
                activeOpacity={0.75}
                style={[
                  styles.chip,
                  {
                    backgroundColor: isAmbientActive ? 'rgba(255, 255, 255, 0.08)' : colors.surfaceContainerHigh,
                    borderColor: isAmbientActive ? 'transparent' : colors.border,
                  },
                ]}
                onPress={() => sendMessage(chip.replace(/^[^\s]+\s/, ''))}
              >
                <Text style={[styles.chipText, { color: isAmbientActive ? '#FFFFFF' : colors.text }]}>{chip}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      ) : (
        <View>
          <View style={styles.chatHeaderRow}>
            <Text style={[styles.chatSavedLabel, { color: isAmbientActive ? 'rgba(255, 255, 255, 0.55)' : colors.textSecondary }]}>
              Saved conversation ({messages.length})
            </Text>
            <TouchableOpacity activeOpacity={0.7} onPress={handleClearChat} style={styles.clearBtn}>
              <Ionicons name="trash-outline" size={12} color={isAmbientActive ? 'rgba(255, 255, 255, 0.7)' : colors.textSecondary} />
              <Text style={[styles.clearBtnText, { color: isAmbientActive ? 'rgba(255, 255, 255, 0.7)' : colors.textSecondary }]}>
                Clear
              </Text>
            </TouchableOpacity>
          </View>
          <ScrollView
            ref={scrollRef}
            nestedScrollEnabled={true}
            keyboardShouldPersistTaps="handled"
            style={styles.scrollArea}
            contentContainerStyle={styles.scrollContent}
            onLayout={() => scheduleScrollToEnd(false)}
            onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
          >
          {messages.map((msg) => (
            <View
              key={msg.id}
              style={[
                styles.bubble,
                msg.role === 'user'
                  ? [styles.userBubble, { backgroundColor: isAmbientActive ? 'rgba(255, 255, 255, 0.22)' : colors.primary }]
                  : [
                      styles.botBubble,
                      {
                        backgroundColor: isAmbientActive ? 'rgba(255, 255, 255, 0.08)' : colors.surfaceContainerHigh,
                        borderColor: isAmbientActive ? 'transparent' : colors.border,
                      },
                    ],
              ]}
            >
              {msg.role === 'assistant' ? (
                <FormattedMarkdownText
                  text={msg.text}
                  baseColor={isAmbientActive ? '#FFFFFF' : colors.text}
                  boldColor={isAmbientActive ? '#FFFFFF' : colors.text}
                  style={styles.botText}
                />
              ) : (
                <Text style={[styles.userText, { color: isAmbientActive ? '#FFFFFF' : colors.onPrimary }]}>{msg.text}</Text>
              )}
            </View>
          ))}
          {loading && (
            <View
              style={[
                styles.bubble,
                styles.botBubble,
                styles.loadingRow,
                {
                  backgroundColor: isAmbientActive ? 'rgba(255, 255, 255, 0.08)' : colors.surfaceContainerHigh,
                  borderColor: isAmbientActive ? 'transparent' : colors.border,
                },
              ]}
            >
              <LoadingIndicator size="small" color={isAmbientActive ? '#FFFFFF' : colors.primary} />
              <Text style={[styles.loadingText, { color: isAmbientActive ? 'rgba(255, 255, 255, 0.70)' : colors.textSecondary }]}>Analyzing title...</Text>
            </View>
          )}
          {chatError && !loading && (
            <View
              style={[
                styles.bubble,
                styles.botBubble,
                styles.errorBubble,
                {
                  backgroundColor: isAmbientActive ? 'rgba(255, 255, 255, 0.08)' : colors.surfaceContainerHigh,
                  borderColor: isAmbientActive ? 'rgba(255, 255, 255, 0.16)' : colors.border,
                },
              ]}
            >
              <Text style={[styles.errorText, { color: isAmbientActive ? 'rgba(255, 255, 255, 0.78)' : colors.textSecondary }]}>
                {chatError.message}
              </Text>
              <TouchableOpacity
                activeOpacity={0.75}
                style={styles.retryRow}
                onPress={() => sendMessage(chatError.retryText, true)}
              >
                <Feather name="rotate-cw" size={12} color={isAmbientActive ? '#FFFFFF' : colors.primary} />
                <Text style={[styles.retryText, { color: isAmbientActive ? '#FFFFFF' : colors.primary }]}>Try again</Text>
              </TouchableOpacity>
            </View>
          )}
        </ScrollView>
        </View>
      )}

      {/* Input bar */}
      <View
        style={[
          styles.inputContainer,
          {
            backgroundColor: isAmbientActive ? 'rgba(255, 255, 255, 0.08)' : colors.surfaceContainerHigh,
            borderColor: isAmbientActive ? 'transparent' : colors.border,
          },
        ]}
      >
        <TextInput
          style={[styles.input, { color: isAmbientActive ? '#FFFFFF' : colors.text }]}
          placeholder={`Ask about ${movie.title || movie.name}...`}
          placeholderTextColor={isAmbientActive ? 'rgba(255, 255, 255, 0.45)' : colors.textSecondary}
          value={input}
          onChangeText={setInput}
          onSubmitEditing={() => sendMessage()}
          returnKeyType="send"
          blurOnSubmit={false}
        />
        <TouchableOpacity
          activeOpacity={0.8}
          style={[
            styles.sendButton,
            { backgroundColor: isAmbientActive ? 'rgba(255, 255, 255, 0.22)' : colors.primary },
            !input.trim() && { opacity: 0.4 },
          ]}
          onPress={() => sendMessage()}
          disabled={!input.trim() || loading}
        >
          <Ionicons name="arrow-up" size={17} color="#FFFFFF" />
        </TouchableOpacity>
      </View>
    </View>
  );
};

export default MovieChatSection;

const styles = StyleSheet.create({
  container: {
    paddingTop: 8,
  },
  emptyContainer: {
    alignItems: 'center',
    paddingVertical: 12,
    gap: 6,
  },
  greetingText: {
    color: C.text,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
    marginTop: 4,
  },
  subGreetingText: {
    color: C.muted,
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 17,
    paddingHorizontal: 12,
    marginBottom: 8,
  },
  chipsContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 6,
  },
  chip: {
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.1)',
  },
  chipText: {
    color: '#E0E0E0',
    fontSize: 11.5,
    fontWeight: '500',
  },
  scrollArea: {
    maxHeight: 280,
    marginBottom: 8,
  },
  chatHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
    paddingHorizontal: 2,
  },
  chatSavedLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  clearBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
    paddingHorizontal: 6,
    borderRadius: 8,
  },
  clearBtnText: {
    fontSize: 11,
    fontWeight: '600',
  },
  scrollContent: {
    paddingVertical: 6,
    gap: 10,
  },
  bubble: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    maxWidth: '88%',
  },
  userBubble: {
    backgroundColor: C.red,
    alignSelf: 'flex-end',
    borderBottomRightRadius: 2,
  },
  botBubble: {
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    alignSelf: 'flex-start',
    borderBottomLeftRadius: 2,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
  },
  userText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    lineHeight: 19,
  },
  botText: {
    color: '#E0E0E0',
    fontSize: 13.5,
    lineHeight: 20,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  loadingText: {
    color: C.mutedSoft,
    fontSize: 13,
  },
  errorBubble: {
    gap: 8,
  },
  errorText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  retryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    alignSelf: 'flex-start',
  },
  retryText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    borderRadius: 22,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.12)',
    paddingLeft: 14,
    paddingRight: 6,
    paddingVertical: 4,
    marginTop: 6,
  },
  input: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 13.5,
    paddingVertical: 6,
  },
  sendButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: C.red,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
