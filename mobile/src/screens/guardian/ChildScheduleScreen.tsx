import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/LocaleContext';
import { childListState, fetchChildren, scheduleChildren } from '../../services/children';
import type { ChildRow } from '../../types';
import { nameAmong } from '../../utils/childName';
import { FamilyWeek } from '../family/FamilyWeek';

/**
 * "Schema" for a guardian: each child's PUBLISHED week, one child at a time.
 * The week itself — what it shows and never shows — is screens/family/FamilyWeek.tsx,
 * which the pupil's own schedule draws too.
 */

export function ChildScheduleScreen({ comingAsked }: { readonly comingAsked?: number }): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { authState } = useAuth();
  const { t } = useI18n();
  const [children, setChildren] = useState<ChildRow[]>([]);
  const [childId, setChildId] = useState<string | null>(null);
  const [childrenFailed, setChildrenFailed] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const selected = children.find((child) => child.id === childId) ?? children[0] ?? null;

  const loadChildren = useCallback(async () => {
    if (!authState.teacherId) return;
    try {
      setChildren(scheduleChildren(await fetchChildren()));
      setChildrenFailed(false);
    } catch {
      setChildrenFailed(true);
    }
  }, [authState.teacherId]);

  useEffect(() => {
    void loadChildren().finally(() => setIsLoading(false));
  }, [loadChildren]);

  const onRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await loadChildren();
    setIsRefreshing(false);
  }, [loadChildren]);

  const listState = childListState({ loading: isLoading, failed: childrenFailed, count: children.length });

  if (listState === 'LOADING') {
    return (
      <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      </SafeAreaView>
    );
  }

  if (!selected) {
    // A failed read says so and can be pulled to retry (common.loadError says
    // how); only a read that answered no children says none are linked.
    return (
      <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
        <ScrollView
          contentContainerStyle={styles.center}
          refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />}
        >
          {listState === 'FAILED' ? (
            <Text style={styles.errorText}>{t('common.loadError')}</Text>
          ) : (
            <>
              <Text style={styles.emptyTitle}>{t('guardian.noChildrenTitle')}</Text>
              <Text style={styles.emptyBody}>{t('guardian.noChildrenBody')}</Text>
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <FamilyWeek
      studentId={selected.id}
      title={t('childSchedule.title', { name: nameAmong(selected, children) })}
      subtitle={t('childSchedule.body')}
      reload={loadChildren}
      comingAsked={comingAsked}
      listName={children.length > 1 ? nameAmong(selected, children) : undefined}
      ofAgeName={selected.ofAge ? nameAmong(selected, children) : undefined}
      selector={
        children.length > 1 ? (
          <View style={styles.chipRow}>
            {children.map((child) => (
              <TouchableOpacity
                key={child.id}
                accessibilityRole="button"
                accessibilityState={{ selected: child.id === selected.id }}
                onPress={() => setChildId(child.id)}
                style={[styles.chip, child.id === selected.id && styles.chipActive]}
              >
                <Text style={[styles.chipText, child.id === selected.id && styles.chipTextActive]}>
                  {nameAmong(child, children)}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        ) : null
      }
    />
  );
}

const useStyles = makeStyles((c) => ({
  container: { flex: 1, backgroundColor: c.background },
  center: { padding: 32, alignItems: 'center' },
  errorText: { color: c.danger, paddingHorizontal: 16, paddingBottom: 8 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingTop: 8 },
  chip: { borderColor: c.border, borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  chipActive: { backgroundColor: c.primary, borderColor: c.primary },
  chipText: { color: c.textMuted, fontSize: 13 },
  chipTextActive: { color: c.onPrimary, fontWeight: '600' },
  emptyTitle: { color: c.text, fontSize: 16, fontWeight: '700' },
  emptyBody: { color: c.textMuted, paddingHorizontal: 16, paddingBottom: 8 },
}));
