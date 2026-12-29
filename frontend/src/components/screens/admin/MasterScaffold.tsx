import { Ionicons } from '@expo/vector-icons';
import type { Href } from 'expo-router';
import type { ReactNode } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { BrandHeader } from '@/components/BrandHeader';
import { BackLink } from '@/components/ui/BackLink';
import { FilterChips, type FilterChipOption } from '@/components/ui/FilterChips';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { getHeaderSubtitle } from '@/utils/user';

interface MasterListScaffoldProps {
  title: string;
  subtitle: string;
  searchPlaceholder: string;
  search: string;
  onSearchChange: (value: string) => void;
  filters: FilterChipOption<string>[];
  filterValue: string;
  onFilterChange: (value: string) => void;
  addLabel: string;
  onAdd: () => void;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  isEmpty: boolean;
  emptyTitle: string;
  emptyMessage: string;
  children: ReactNode;
}

export function MasterListScaffold({
  title,
  subtitle,
  searchPlaceholder,
  search,
  onSearchChange,
  filters,
  filterValue,
  onFilterChange,
  addLabel,
  onAdd,
  loading,
  error,
  onRetry,
  isEmpty,
  emptyTitle,
  emptyMessage,
  children,
}: MasterListScaffoldProps) {
  const { user } = useAuth();

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <BackLink fallbackHref={'/master' as Href} />
        <View style={styles.titleBlock}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.subtitle}>{subtitle}</Text>
        </View>

        <View style={styles.searchBox}>
          <Ionicons name="search" size={20} color={Colors.outline} />
          <TextInput
            value={search}
            onChangeText={onSearchChange}
            placeholder={searchPlaceholder}
            placeholderTextColor={Colors.outline}
            style={styles.searchInput}
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>

        <FilterChips options={filters} selected={filterValue} onChange={onFilterChange} />

        {loading ? (
          <LoadingState />
        ) : error ? (
          <ErrorState message={error} onRetry={onRetry} />
        ) : (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={addLabel}
              onPress={onAdd}
              style={({ pressed }) => [styles.addButton, pressed && styles.pressed]}>
              <Ionicons name="add" size={20} color={Colors.onPrimary} />
              <Text style={styles.addButtonText}>{addLabel}</Text>
            </Pressable>

            {isEmpty ? (
              <EmptyState icon="file-tray-outline" title={emptyTitle} message={emptyMessage} />
            ) : (
              <View style={styles.list}>{children}</View>
            )}
          </>
        )}
      </ScrollView>
    </View>
  );
}

interface MasterCardProps {
  title: string;
  badge?: ReactNode;
  children: ReactNode;
  onEdit: () => void;
  onToggleActive: () => void;
  isActive: boolean;
  toggleLabel?: string;
  toggleDisabled?: boolean;
}

export function MasterCard({
  title,
  badge,
  children,
  onEdit,
  onToggleActive,
  isActive,
  toggleLabel,
  toggleDisabled = false,
}: MasterCardProps) {
  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <Text style={styles.cardTitle}>{title}</Text>
        {badge}
      </View>
      {children}
      <View style={styles.cardActions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Ubah ${title}`}
          onPress={onEdit}
          style={({ pressed }) => [styles.actionButton, pressed && styles.pressed]}>
          <Ionicons name="pencil-outline" size={16} color={Colors.primary} />
          <Text style={styles.editText}>Ubah</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={toggleLabel ?? (isActive ? 'Nonaktifkan' : 'Aktifkan')}
          disabled={toggleDisabled}
          onPress={onToggleActive}
          style={({ pressed }) => [
            styles.actionButton,
            !isActive && styles.activateButton,
            pressed && styles.pressed,
            toggleDisabled && styles.disabled,
          ]}>
          <Ionicons
            name={isActive ? 'trash-outline' : 'refresh-outline'}
            size={16}
            color={isActive ? Colors.danger : Colors.statusAman}
          />
          <Text style={[styles.toggleText, { color: isActive ? Colors.danger : Colors.statusAman }]}>
            {toggleLabel ?? (isActive ? 'Nonaktifkan' : 'Aktifkan')}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

export function MasterDetailRow({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  content: {
    padding: Spacing.pageMargin,
    gap: Spacing.md,
    paddingBottom: Spacing.section,
  },
  titleBlock: {
    gap: 4,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: Colors.text,
    letterSpacing: -0.25,
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.textSecondary,
  },
  searchBox: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surface,
  },
  searchInput: {
    flex: 1,
    minHeight: 48,
    fontSize: 14,
    color: Colors.text,
  },
  addButton: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  addButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.onPrimary,
  },
  pressed: {
    opacity: 0.85,
  },
  disabled: {
    opacity: 0.5,
  },
  list: {
    gap: Spacing.md,
  },
  card: {
    gap: Spacing.sm,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  cardTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  cardActions: {
    marginTop: Spacing.xs,
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  actionButton: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  activateButton: {
    borderColor: Colors.statusAman,
  },
  editText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.primary,
  },
  toggleText: {
    fontSize: 13,
    fontWeight: '600',
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  detailLabel: {
    fontSize: 13,
    color: Colors.textSecondary,
  },
  detailValue: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
});
