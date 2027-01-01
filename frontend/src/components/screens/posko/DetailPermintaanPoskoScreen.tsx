import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, type Href } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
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
  const requestSeqRef = useRef(0);

  const loadData = useCallback(async () => {
    const requestId = requestSeqRef.current + 1;
    requestSeqRef.current = requestId;
    if (!Number.isInteger(permintaanId) || permintaanId <= 0) {
      setPermintaan(null);
      setError('ID permintaan tidak valid.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { data } = await api.get<PermintaanPosko>(`/permintaan-posko/${permintaanId}`);
      if (requestSeqRef.current !== requestId) return;
      setPermintaan(data);
      setError(null);
    } catch (err) {
      if (requestSeqRef.current !== requestId) return;
      setError(getApiErrorMessage(err, 'Gagal memuat detail permintaan.'));
    } finally {
      if (requestSeqRef.current === requestId) setLoading(false);
    }
  }, [permintaanId]);

  useFocusEffect(
    useCallback(() => {
      void loadData();
    }, [loadData])
  );

  const activePermintaan = permintaan?.id === permintaanId ? permintaan : null;
  const status = activePermintaan ? getPermintaanStatusMeta(activePermintaan.status) : null;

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

        {!activePermintaan && loading ? (
          <LoadingState message="Memuat detail permintaan..." />
        ) : null}

        {!loading && error && !activePermintaan ? (
          <ErrorState message={error} onRetry={() => void loadData()} />
        ) : null}

        {activePermintaan && status ? (
          <>
            {error ? <ErrorState message={error} onRetry={() => void loadData()} /> : null}

            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <View style={styles.cardHeaderText}>
                  <Text style={styles.cardTitle}>Permintaan #{activePermintaan.id}</Text>
                  <Text style={styles.cardDate}>
                    Diajukan {formatDateTime(activePermintaan.tgl_minta)}
                  </Text>
                </View>
                <Badge label={status.label} tone={status.tone} />
              </View>
              <View style={styles.metaRow}>
                <Text style={styles.metaLabel}>Posko</Text>
                <Text style={styles.metaValue}>{activePermintaan.nama_posko}</Text>
              </View>
              {activePermintaan.diputuskan_at ? (
                <View style={styles.metaRow}>
                  <Text style={styles.metaLabel}>Diputuskan</Text>
                  <Text style={styles.metaValue}>
                    {formatDateTime(activePermintaan.diputuskan_at)}
                  </Text>
                </View>
              ) : null}
            </View>

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Daftar Barang Diminta</Text>
              <Text style={styles.sectionHint}>{activePermintaan.items.length} Item</Text>
            </View>

            <View style={styles.card}>
              {activePermintaan.items.map((item, index) => {
                const isLast = index === activePermintaan.items.length - 1;
                return (
                  <View
                    key={item.id}
                    style={[styles.itemBlock, !isLast && styles.rowDivider]}>
                    <Text style={styles.itemName}>{item.nama_barang}</Text>
                    <View style={styles.progressGrid}>
                      <View style={styles.progressCell}>
                        <Text style={styles.progressLabel}>Diminta</Text>
                        <Text style={styles.progressValue}>
                          {formatQuantity(item.qty_minta)} {item.satuan_dasar}
                        </Text>
                      </View>
                      <View style={styles.progressCell}>
                        <Text style={styles.progressLabel}>Dalam Perjalanan</Text>
                        <Text style={styles.progressValue}>
                          {formatQuantity(item.qty_dalam_perjalanan)}{' '}
                          {item.satuan_dasar}
                        </Text>
                      </View>
                      <View style={styles.progressCell}>
                        <Text style={styles.progressLabel}>Diterima</Text>
                        <Text style={styles.progressValue}>
                          {formatQuantity(item.qty_diterima)} {item.satuan_dasar}
                        </Text>
                      </View>
                      <View style={styles.progressCell}>
                        <Text style={styles.progressLabel}>Sisa</Text>
                        <Text style={styles.progressValue}>
                          {formatQuantity(item.qty_sisa)} {item.satuan_dasar}
                        </Text>
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>

            {activePermintaan.tag_urgensi && activePermintaan.tag_urgensi.length > 0 ? (
              <View style={styles.card}>
                <Text style={styles.fieldLabel}>Tag Urgensi</Text>
                <View style={styles.tagRow}>
                  {activePermintaan.tag_urgensi.map((tag) => (
                    <View key={tag} style={styles.tagChip}>
                      <Text style={styles.tagText}>{tag}</Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {activePermintaan.catatan_lapangan ? (
              <View style={styles.card}>
                <Text style={styles.fieldLabel}>Catatan Lapangan</Text>
                <Text style={styles.bodyText}>{activePermintaan.catatan_lapangan}</Text>
              </View>
            ) : null}

            {activePermintaan.alasan_tolak ? (
              <View style={styles.rejectedBox}>
                <Ionicons
                  name="close-circle-outline"
                  size={18}
                  color={Colors.onDangerContainer}
                />
                <Text style={styles.rejectedText}>
                  Alasan penolakan: {activePermintaan.alasan_tolak}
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
  itemBlock: {
    gap: Spacing.sm,
    paddingVertical: Spacing.md,
  },
  rowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: Colors.outlineVariant,
  },
  itemName: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.text,
  },
  progressGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  progressCell: {
    width: '47%',
    gap: 2,
    padding: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: Colors.surfaceLow,
  },
  progressLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.outline,
  },
  progressValue: {
    fontSize: 13,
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
