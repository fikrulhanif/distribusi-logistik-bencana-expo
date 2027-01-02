import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Badge } from '@/components/ui/Badge';
import { EmptyState, LoadingState } from '@/components/ui/StateViews';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import {
  loadSavedPublicReports,
  removeSavedPublicReport,
} from '@/services/laporanBencanaService';
import {
  getJenisBencanaLabel,
  getStatusLaporanMeta,
  type SavedLaporanEntry,
} from '@/types/laporanBencana';
import { formatDateTime } from '@/utils/format';

export default function PublicHomeScreen() {
  const router = useRouter();
  const [savedReports, setSavedReports] = useState<SavedLaporanEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadReports = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    try {
      const items = await loadSavedPublicReports();
      setSavedReports(items);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadReports(false);
    }, [loadReports])
  );

  const goToLogin = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/login' as Href);
  };

  const confirmRemoveLocal = (entry: SavedLaporanEntry) => {
    Alert.alert(
      'Hapus dari Perangkat?',
      `Kode ${entry.kode_laporan} hanya dihapus dari riwayat perangkat ini. Data laporan di server BPBD tetap aman.`,
      [
        { text: 'Batal', style: 'cancel' },
        {
          text: 'Hapus',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              const updated = await removeSavedPublicReport(entry.kode_laporan);
              setSavedReports(updated);
            })();
          },
        },
      ]
    );
  };

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Masuk Petugas"
          onPress={goToLogin}
          style={({ pressed }) => [styles.headerBack, pressed && styles.pressed]}>
          <Ionicons name="arrow-back" size={20} color={Colors.primary} />
          <Text style={styles.headerBackText}>Petugas</Text>
        </Pressable>

        <Text style={styles.headerTitle} numberOfLines={1}>
          Pelaporan Bencana
        </Text>

        <View style={styles.guestChip}>
          <Text style={styles.guestChipText}>Mode Tamu</Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              void loadReports(true);
            }}
            colors={[Colors.primary]}
            tintColor={Colors.primary}
          />
        }>
        <View style={styles.heroCard}>
          <View style={styles.heroTitleRow}>
            <View style={styles.heroIconWrap}>
              <Ionicons name="megaphone-outline" size={22} color={Colors.primary} />
            </View>
            <Text style={styles.heroTitle}>
              Laporkan Kejadian Bencana di Sekitar Anda
            </Text>
          </View>
          <Text style={styles.heroBody}>
            Tidak perlu akun. Laporan diverifikasi petugas BPBD Kota Padang untuk
            penanganan posko dan penyaluran bantuan logistik.
          </Text>
        </View>

        <View style={styles.actionsGroup}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Laporkan Bencana Baru"
            onPress={() => router.push('/(public)/lapor' as Href)}
            style={({ pressed }) => [styles.primaryActionCard, pressed && styles.pressed]}>
            <View style={styles.primaryActionIcon}>
              <Ionicons name="camera-outline" size={24} color={Colors.onPrimary} />
            </View>
            <View style={styles.actionTextBlock}>
              <Text style={styles.primaryActionTitle}>Laporkan Bencana Baru</Text>
              <Text style={styles.primaryActionSubtitle}>
                Kirim foto kejadian & titik lokasi GPS
              </Text>
            </View>
            <Ionicons name="arrow-forward" size={22} color={Colors.onPrimary} />
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Lacak Status Laporan"
            onPress={() => router.push('/(public)/lacak' as Href)}
            style={({ pressed }) => [
              styles.secondaryActionCard,
              pressed && styles.pressed,
            ]}>
            <View style={styles.secondaryActionIcon}>
              <Ionicons name="search-outline" size={22} color={Colors.primary} />
            </View>
            <View style={styles.actionTextBlock}>
              <Text style={styles.secondaryActionTitle}>Lacak Status Laporan</Text>
              <Text style={styles.secondaryActionSubtitle}>
                Pantau verifikasi & progres bantuan
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={22} color={Colors.primary} />
          </Pressable>
        </View>

        <View style={styles.savedSection}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Laporan Tersimpan di Perangkat Ini</Text>
            <View style={styles.countBadge}>
              <Text style={styles.countBadgeText}>{savedReports.length}</Text>
            </View>
          </View>

          {loading ? (
            <LoadingState message="Memuat riwayat laporan lokal..." />
          ) : savedReports.length === 0 ? (
            <EmptyState
              icon="document-text-outline"
              title="Belum Ada Laporan Tersimpan"
              message="Laporan yang Anda kirim atau lacak akan otomatis disimpan di perangkat ini agar mudah dipantau kembali."
            />
          ) : (
            <View style={styles.savedList}>
              {savedReports.map((item) => {
                const statusMeta = getStatusLaporanMeta(item.status);
                const metaLine = item.nama_posko
                  ? `${formatDateTime(item.created_at)} WIB · ${item.nama_posko}`
                  : `${formatDateTime(item.created_at)} WIB`;
                return (
                  <Pressable
                    key={item.kode_laporan}
                    accessibilityRole="button"
                    accessibilityLabel={`Lacak laporan ${item.kode_laporan}`}
                    onPress={() =>
                      router.push(
                        `/(public)/lacak?kode=${encodeURIComponent(item.kode_laporan)}` as Href
                      )
                    }
                    onLongPress={() => confirmRemoveLocal(item)}
                    style={({ pressed }) => [
                      styles.savedCard,
                      pressed && styles.pressed,
                    ]}>
                    <View style={styles.savedCardMain}>
                      <View style={styles.savedCardTop}>
                        <Text style={styles.kodeText} numberOfLines={1}>
                          {item.kode_laporan}
                        </Text>
                        <Badge label={statusMeta.shortLabel} tone={statusMeta.tone} />
                      </View>
                      <Text style={styles.savedTitle} numberOfLines={1}>
                        {getJenisBencanaLabel(item.jenis_bencana)} · {item.alamat}
                      </Text>
                      <Text style={styles.savedMeta} numberOfLines={2}>
                        {metaLine}
                      </Text>
                    </View>
                    <View style={styles.savedCardRight}>
                      <Ionicons
                        name="chevron-forward"
                        size={20}
                        color={Colors.textSecondary}
                      />
                    </View>
                  </Pressable>
                );
              })}
              <Text style={styles.savedHint}>
                Tekan lama kartu untuk menghapus kode dari riwayat perangkat ini.
              </Text>
            </View>
          )}
        </View>

        <View style={styles.footer}>
          <Text style={styles.footerText}>Petugas BPBD, Posko, atau Relawan? </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Masuk di sini"
            hitSlop={8}
            onPress={goToLogin}
            style={({ pressed }) => pressed && styles.pressed}>
            <Text style={styles.footerLink}>Masuk di sini</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.pageMargin,
    paddingVertical: Spacing.sm,
    backgroundColor: Colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: Colors.outlineVariant,
  },
  headerBack: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingRight: Spacing.xs,
  },
  headerBackText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.primary,
  },
  headerTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
    textAlign: 'center',
  },
  guestChip: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 5,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  guestChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: Spacing.pageMargin,
    paddingTop: Spacing.lg,
    paddingBottom: Spacing.xl,
    gap: Spacing.lg,
  },
  heroCard: {
    backgroundColor: Colors.surface,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    borderLeftWidth: 4,
    borderLeftColor: Colors.primary,
    padding: Spacing.lg,
    gap: Spacing.sm,
  },
  heroTitleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
  },
  heroIconWrap: {
    width: 36,
    height: 36,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.primaryContainer,
  },
  heroTitle: {
    flex: 1,
    fontSize: 19,
    lineHeight: 25,
    fontWeight: '700',
    color: Colors.text,
  },
  heroBody: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.textSecondary,
  },
  actionsGroup: {
    gap: Spacing.md,
  },
  primaryActionCard: {
    minHeight: 74,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    backgroundColor: Colors.primary,
    borderRadius: Radius.xl,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.md,
  },
  primaryActionIcon: {
    width: 44,
    height: 44,
    borderRadius: Radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
  },
  primaryActionTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.onPrimary,
  },
  primaryActionSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    color: 'rgba(255, 255, 255, 0.85)',
  },
  secondaryActionCard: {
    minHeight: 74,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    backgroundColor: Colors.surface,
    borderRadius: Radius.xl,
    borderWidth: 1.5,
    borderColor: Colors.primary,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.md,
  },
  secondaryActionIcon: {
    width: 44,
    height: 44,
    borderRadius: Radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.primaryContainer,
  },
  secondaryActionTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.primary,
  },
  secondaryActionSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  actionTextBlock: {
    flex: 1,
    gap: 2,
  },
  savedSection: {
    gap: Spacing.md,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  sectionTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  countBadge: {
    minWidth: 28,
    height: 28,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.sm,
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
  },
  countBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  savedList: {
    gap: Spacing.md,
  },
  savedCard: {
    minHeight: 84,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    backgroundColor: Colors.surface,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    padding: Spacing.lg,
  },
  savedCardMain: {
    flex: 1,
    gap: Spacing.xs,
  },
  savedCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  kodeText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
    color: Colors.primary,
  },
  savedTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.text,
  },
  savedMeta: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  savedCardRight: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  savedHint: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.textSecondary,
    textAlign: 'center',
  },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 'auto',
    paddingTop: Spacing.md,
  },
  footerText: {
    fontSize: 13,
    color: Colors.textSecondary,
  },
  footerLink: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.primary,
    textDecorationLine: 'underline',
  },
  pressed: {
    opacity: 0.82,
  },
});
