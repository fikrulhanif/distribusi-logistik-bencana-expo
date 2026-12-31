import { Ionicons } from '@expo/vector-icons';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { BrandHeader } from '@/components/BrandHeader';
import { RingkasanSituasiAiCard } from '@/components/screens/admin/RingkasanSituasiAiCard';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { getHeaderSubtitle } from '@/utils/user';

export default function AdminLaporanScreen() {
  const { user } = useAuth();

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Laporan & Analitik</Text>
          <Text style={styles.subtitle}>
            Ringkasan situasi lapangan berbasis AI dari data resmi gudang dan posko.
          </Text>
        </View>

        <RingkasanSituasiAiCard />

        <View style={styles.infoCard}>
          <Ionicons name="bar-chart-outline" size={20} color={Colors.textSecondary} />
          <Text style={styles.infoText}>
            Grafik pemenuhan posko, riwayat mutasi stok, evaluasi DSS, dan ekspor PDF
            akan ditambahkan pada tahap berikutnya.
          </Text>
        </View>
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
  infoCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  infoText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
});
