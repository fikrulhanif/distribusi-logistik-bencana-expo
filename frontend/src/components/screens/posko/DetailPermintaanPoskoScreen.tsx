import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, type Href } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { BackLink } from '@/components/ui/BackLink';
import { Badge } from '@/components/ui/Badge';
import { ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { PermintaanPosko } from '@/types/posko';
import { formatDateTime, formatQuantity } from '@/utils/format';
import { getPermintaanStatusMeta } from '@/utils/posko';
import { getHeaderSubtitle } from '@/utils/user';

export function DetailPermintaanPoskoScreen() {
  const { user } = useAuth();
  const params = useLocalSearchParams<{ id?: string }>();
  const permintaanId = Number(params.id);

  const [permintaan, setPermintaan] = useState<PermintaanPosko | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!Number.isInteger(permintaanId) || permintaanId <= 0) {
      setError('ID permintaan tidak valid.');
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const { data } = await api.get<PermintaanPosko>(`/permintaan-posko/${permintaanId}`);
      setPermintaan(data);
      setError(null);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Gagal memuat detail permintaan.'));
    } finally {
      setLoading(false);
    }
  }, [permintaanId]);

  useFocusEffect(
    useCallback(() => {
      void loadData();
    }, [loadData])
  );

  const status = permintaan ? getPermintaanStatusMeta(permintaan.status) : null;

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView contentContainerStyle={styles.content}>
        <BackLink fallbackHref={'/permintaan' as Href} />
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Detail Permintaan</Text>
          <Text style={styles.subtitle}>
            Rincian barang, catatan lapangan, dan keputusan admin gudang.
          </Text>
        </View>

        {loading && !permintaan ? <LoadingState message="Memuat detail permintaan..." /> : null}

        {!loading && error && !permintaan ? (
          <ErrorState message={error} onRetry={() => void loadData()} />
        ) : null}

        {permintaan && status ? (
          <>
            {error ? <ErrorState message={error} onRetry={() => void loadData()} /> : null}

            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <View style={styles.cardHeaderText}>
                  <Text style={styles.cardTitle}>Permintaan #{permintaan.id}</Text>
                  <Text style={styles.cardDate}>
                    Diajukan {formatDateTime(permintaan.tgl_minta)}
                  </Text>
                </View>
                <Badge label={status.label} tone={status.tone} />
              </View>
              <View style={styles.metaRow}>
                <Text style={styles.metaLabel}>Posko</Text>
                <Text style={styles.metaValue}>{permintaan.nama_posko}</Text>
              </View>
              {permintaan.diputuskan_at ? (
                <View style={styles.metaRow}>
                  <Text style={styles.metaLabel}>Diputuskan</Text>
                  <Text style={styles.metaValue}>
                    {formatDateTime(permintaan.diputuskan_at)}
                  </Text>
                </View>
              ) : null}
            </View>

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Daftar Barang Diminta</Text>
              <Text style={styles.sectionHint}>{permintaan.items.length} Item</Text>
            </View>

            <View style={styles.card}>
              {permintaan.items.map((item, index) => {
                const isLast = index === permintaan.items.length - 1;
                return (
                  <View
                    key={item.id}
                    style={[styles.itemRow, !isLast && styles.rowDivider]}>
                    <Text style={styles.itemName}>{item.nama_barang}</Text>
                    <Text style={styles.itemQty}>
                      {formatQuantity(item.qty_minta)} {item.satuan_dasar}
                    </Text>
                  </View>
                );
              })}
            </View>

            {permintaan.tag_urgensi && permintaan.tag_urgensi.length > 0 ? (
              <View style={styles.card}>
                <Text style={styles.fieldLabel}>Tag Urgensi</Text>
                <View style={styles.tagRow}>
                  {permintaan.tag_urgensi.map((tag) => (
                    <View key={tag} style={styles.tagChip}>
                      <Text style={styles.tagText}>{tag}</Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {permintaan.catatan_lapangan ? (
              <View style={styles.card}>
                <Text style={styles.fieldLabel}>Catatan Lapangan</Text>
                <Text style={styles.bodyText}>{permintaan.catatan_lapangan}</Text>
              </View>
            ) : null}

            {permintaan.alasan_tolak ? (
              <View style={styles.rejectedBox}>
                <Ionicons
                  name="close-circle-outline"
                  size={18}
                  color={Colors.onDangerContainer}
                />
                <Text style={styles.rejectedText}>
                  Alasan penolakan: {permintaan.alasan_tolak}
                </Text>
              </View>
            ) : null}
          </>
        ) : null}
      </ScrollView>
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
  card: {
    gap: Spacing.md,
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
  cardHeaderText: {
    flex: 1,
    gap: 2,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  cardDate: {
    fontSize: 12,
    color: Colors.textSecondary,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  metaLabel: {
    fontSize: 13,
    color: Colors.textSecondary,
  },
  metaValue: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
    textAlign: 'right',
  },
  sectionHeader: {
    marginTop: Spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  sectionTitle: {
    flex: 1,
    fontSize: 18,
    fontWeight: '700',
    color: Colors.text,
  },
  sectionHint: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  itemRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
    paddingVertical: Spacing.sm,
  },
  rowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: Colors.outlineVariant,
  },
  itemName: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    color: Colors.text,
  },
  itemQty: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.outline,
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.text,
  },
  tagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  tagChip: {
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.xs,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  tagText: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  rejectedBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.dangerContainer,
  },
  rejectedText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onDangerContainer,
  },
});
