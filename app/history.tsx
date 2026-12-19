import React, { useState, useCallback, useRef } from "react";
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  Animated,
  PanResponder,
  Dimensions,
  Modal,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useFocusEffect, useRouter } from "expo-router";
import { ThemedDialog } from "../src/components/shared/ThemedDialog";
import { useAppTheme } from "../src/theme";
import { useSafeAreaInsets } from "react-native-safe-area-context";

interface HistoryItem {
  query: string;
  date: string;
}

const { width } = Dimensions.get("window");
const SWIPE_THRESHOLD = -80;

// Native Date Formatter (Replaces Moment)
const formatDate = (dateStr: string) => {
  const date = new Date(dateStr);
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }).format(date);
};

const HistoryPage = () => {
  const { colors, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const router = useRouter();
  const [currentlyOpenSwipeable, setCurrentlyOpenSwipeable] = useState<number | null>(null);
  const animatedValues = useRef<{[key: string]: Animated.Value}>({}).current;
  const [isAlertVisible, setIsAlertVisible] = useState(false);

  const loadHistory = async () => {
    const jsonValue = await AsyncStorage.getItem("searchHistory");
    if (jsonValue) {
      const parsed = JSON.parse(jsonValue);
      setHistory(parsed.reverse());
    }
  };

  const handleClearHistory = async () => {
    await AsyncStorage.removeItem("searchHistory");
    setHistory([]);
    setIsAlertVisible(false);
  };

  const deleteHistoryItem = async (itemIndex: number) => {
    const updatedHistory = history.filter((_, index) => index !== itemIndex);
    setHistory(updatedHistory);
    await AsyncStorage.setItem("searchHistory", JSON.stringify(updatedHistory));
    if (animatedValues[`item-${itemIndex}`]) {
      animatedValues[`item-${itemIndex}`].setValue(0);
    }
  };

  const groupHistoryByDate = () => {
    const grouped: { Today: HistoryItem[]; Yesterday: HistoryItem[]; Older: HistoryItem[] } = {
      Today: [], Yesterday: [], Older: [],
    };

    const now = new Date();
    const todayStr = now.toDateString();
    const yesterday = new Date();
    yesterday.setDate(now.getDate() - 1);
    const yesterdayStr = yesterday.toDateString();

    history.forEach((item) => {
      const itemDate = new Date(item.date);
      const itemDateStr = itemDate.toDateString();

      if (itemDateStr === todayStr) {
        grouped.Today.push(item);
      } else if (itemDateStr === yesterdayStr) {
        grouped.Yesterday.push(item);
      } else {
        grouped.Older.push(item);
      }
    });

    return grouped;
  };

  useFocusEffect(useCallback(() => { loadHistory(); }, []));

  const getSwipeableItemProps = (itemIndex: number) => {
    if (!animatedValues[`item-${itemIndex}`]) {
      animatedValues[`item-${itemIndex}`] = new Animated.Value(0);
    }
    
    const panResponder = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dx) > Math.abs(gesture.dy),
      onPanResponderGrant: () => {
        if (currentlyOpenSwipeable !== null && currentlyOpenSwipeable !== itemIndex) {
          Animated.spring(animatedValues[`item-${currentlyOpenSwipeable}`], {
            toValue: 0, useNativeDriver: false,
          }).start();
        }
        setCurrentlyOpenSwipeable(itemIndex);
      },
      onPanResponderMove: (_, gesture) => {
        animatedValues[`item-${itemIndex}`].setValue(Math.max(gesture.dx, -100));
      },
      onPanResponderRelease: (_, gesture) => {
        const toValue = gesture.dx < SWIPE_THRESHOLD ? -100 : 0;
        Animated.spring(animatedValues[`item-${itemIndex}`], {
          toValue, useNativeDriver: false,
        }).start();
        if (toValue === 0) setCurrentlyOpenSwipeable(null);
      },
    });
    
    return { panHandlers: panResponder.panHandlers, animatedStyle: { transform: [{ translateX: animatedValues[`item-${itemIndex}`] }] } };
  };

  const groupedHistory = groupHistoryByDate();

  const renderHistoryItem = (item: HistoryItem, index: number, groupOffset: number, isLast: boolean = false) => {
    const itemIndex = groupOffset + index;
    const { animatedStyle, panHandlers } = getSwipeableItemProps(itemIndex);
    
    return (
      <View key={itemIndex} style={[styles.swipeContainer, !isLast && { borderBottomWidth: 1, borderBottomColor: colors.border }]}>
        <Animated.View style={[styles.historyItemContainer, animatedStyle]} {...panHandlers}>
          <TouchableOpacity activeOpacity={0.95}
            style={[styles.historyItem, { backgroundColor: colors.surfaceContainer }]}
            onPress={() => router.push(`/search?prefillQuery=${encodeURIComponent(item.query)}`)}
          >
            <Text style={[styles.queryText, { color: colors.text }]} numberOfLines={1}>{item.query}</Text>
            <Text style={[styles.dateText, { color: colors.textSecondary }]}>{formatDate(item.date)}</Text>
          </TouchableOpacity>
        </Animated.View>
        <TouchableOpacity activeOpacity={0.95} style={[styles.deleteButton, { backgroundColor: colors.error }]} onPress={() => deleteHistoryItem(itemIndex)}>
          <Text style={styles.deleteButtonText}>Delete</Text>
        </TouchableOpacity>
      </View>
    );
  };

  const flatRows = React.useMemo(() => {
    const rows: Array<
      | { kind: 'header'; title: string }
      | { kind: 'item'; item: HistoryItem; globalIndex: number; isFirst: boolean; isLast: boolean }
    > = [];
    let offset = 0;
    for (const [group, items] of Object.entries(groupedHistory)) {
      if (items.length > 0) {
        rows.push({ kind: 'header', title: group });
        items.forEach((item, idx) => {
          rows.push({
            kind: 'item',
            item,
            globalIndex: offset + idx,
            isFirst: idx === 0,
            isLast: idx === items.length - 1,
          });
        });
        offset += items.length;
      }
    }
    return rows;
  }, [groupedHistory]);

  return (
    <View style={[styles.container, { paddingTop: insets.top + 10, backgroundColor: colors.background }]}>
      {/* --- Themed Clear History Dialog --- */}
      <ThemedDialog
        visible={isAlertVisible}
        title="Clear History"
        message="Are you sure you want to delete all search history? This cannot be undone."
        type="danger"
        buttons={[
          { text: 'Cancel', style: 'cancel', onPress: () => setIsAlertVisible(false) },
          { text: 'Clear All', style: 'destructive', onPress: handleClearHistory }
        ]}
        onClose={() => setIsAlertVisible(false)}
      />

      <View style={styles.header}>
        <Text style={[styles.title, { color: colors.text }]}>Search History</Text>
        <TouchableOpacity
          activeOpacity={0.95}
          onPress={() => setIsAlertVisible(true)}
          style={[styles.clearButtonContainer, { backgroundColor: colors.surfaceContainerHigh }]}
        >
          <Text style={[styles.clearButton, { color: colors.text }]}>Clear</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={flatRows}
        keyExtractor={(row, idx) => row.kind === 'header' ? `h-${row.title}` : `i-${row.globalIndex}-${idx}`}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        renderItem={({ item: row }) => {
          if (row.kind === 'header') {
            return <Text style={[styles.groupTitle, { color: colors.primary, marginTop: 12 }]}>{row.title}</Text>;
          }
          return (
            <View
              style={[
                { backgroundColor: colors.surfaceContainer, borderColor: colors.border, borderLeftWidth: 1, borderRightWidth: 1, overflow: 'hidden' },
                row.isFirst && { borderTopWidth: 1, borderTopLeftRadius: 12, borderTopRightRadius: 12 },
                row.isLast && { borderBottomWidth: 1, borderBottomLeftRadius: 12, borderBottomRightRadius: 12, marginBottom: 12 },
              ]}
            >
              {renderHistoryItem(row.item, row.globalIndex, 0, row.isLast)}
            </View>
          );
        }}
        ListEmptyComponent={
          <View style={styles.emptyContainer}>
            <Text style={[styles.emptyText, { color: colors.text }]}>No search history yet.</Text>
          </View>
        }
      />
    </View>
  );
};


export default HistoryPage;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#121212", 
    paddingHorizontal: 16,
    paddingBottom: 120,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 24,
    marginTop: 10,
    paddingHorizontal: 4,
  },
  title: {
    color: "#FFF",
    fontSize: 26,
    fontFamily: "GoogleSansFlex-Bold",
    letterSpacing: -0.5,
  },
  clearButtonContainer: {
    backgroundColor: "rgba(255,255,255,0.08)",
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 20,
  },
  clearButton: {
    color: "#FFF", 
    fontSize: 13,
    fontFamily: 'GoogleSansFlex-Medium',
  },
  groupContainer: {
    marginBottom: 28,
  },
  groupTitle: {
    color: "#888",
    fontSize: 13,
    fontFamily: 'GoogleSansFlex-Bold',
    textTransform: 'uppercase',
    marginBottom: 12,
    letterSpacing: 0.5,
    marginLeft: 4,
  },
  itemsContainer: {
    borderRadius: 16,
    backgroundColor: '#1C1C1E',
    overflow: "hidden",
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.04)',
  },
  swipeContainer: {
    position: "relative",
    height: 72, 
    overflow: "hidden",
  },
  historyItemContainer: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    zIndex: 1,
  },
  historyItem: {
    backgroundColor: "#1C1C1E", 
    paddingHorizontal: 20,
    height: "100%",
    justifyContent: "center",
  },
  queryText: {
    color: "#FFF",
    fontSize: 16,
    fontFamily: 'GoogleSansFlex-Medium',
    marginBottom: 4,
    letterSpacing: -0.2,
  },
  dateText: {
    color: "#777",
    fontSize: 12,
    fontFamily: 'GoogleSansFlex-Medium',
  },
  deleteButton: {
    position: "absolute",
    backgroundColor: "#E50914",
    right: 0,
    top: 0,
    bottom: 0,
    width: 85,
    justifyContent: "center",
    alignItems: "center",
  },
  deleteButtonText: {
    color: "white",
    fontFamily: 'GoogleSansFlex-Bold',
    fontSize: 13,
  },
  emptyContainer: {
    alignItems: "center",
    justifyContent: "center",
    marginTop: 100,
  },
  emptyText: {
    color: "#FFF",
    textAlign: "center",
    fontSize: 18,
    fontFamily: 'GoogleSansFlex-Bold',
  },
  emptySubText: {
    color: "#777",
    textAlign: "center",
    marginTop: 8,
    fontSize: 14,
    fontFamily: 'GoogleSansFlex-Regular',
  },
  // We keep modal styles around for ThemedDialog if it uses them, but ThemedDialog handles itself.
});