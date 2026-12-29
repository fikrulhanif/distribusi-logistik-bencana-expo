import { ScrollView, StyleSheet, Text, View } from 'react-native';
import MapView, { Marker } from 'react-native-maps';

import { BrandHeader } from '@/components/BrandHeader';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { getHeaderSubtitle } from '@/utils/user';

const PADANG_REGION = {
  latitude: -0.9471,
  longitude: 100.4172,
  latitudeDelta: 0.08,
  longitudeDelta: 0.08,
};

const SMOKE_TEST_MARKER = {
  latitude: -0.9471,
  longitude: 100.4172,
};

export function PetaPoskoSmokeScreen() {
  const { user } = useAuth();

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>Peta Posko</Text>

        <View style={styles.legendRow}>
          <LegendItem color={Colors.statusMendesak} label="Mendesak" />
          <LegendItem color={Colors.statusSiaga} label="Siaga" />
          <LegendItem color={Colors.statusAman} label="Aman" />
        </View>

        <View style={styles.mapFrame}>
          <MapView style={styles.map} initialRegion={PADANG_REGION} toolbarEnabled={false}>
            <Marker
              coordinate={SMOKE_TEST_MARKER}
              title="Posko SDN 12 Padang Barat"
              description="Contoh lokasi posko di Kota Padang"
              pinColor={Colors.statusMendesak}
            />
          </MapView>
        </View>

        <View style={styles.infoCard}>
          <Text style={styles.infoTitle}>Peta Interaktif Posko Kota Padang</Text>
          <Text style={styles.infoDescription}>
            Marker posko, jarak Haversine, dan tombol rute Google Maps akan tampil pada layar ini.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

function LegendItem({ color, label }: { color: string; label: string }) {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.legendDot, { backgroundColor: color }]} />
      <Text style={styles.legendLabel}>{label}</Text>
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
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: Colors.text,
    letterSpacing: -0.25,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.lg,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  legendDot: {
    width: 10,
    height: 10,
    borderRadius: Radius.full,
  },
  legendLabel: {
    fontSize: 13,
    fontWeight: '500',
    color: Colors.textSecondary,
  },
  mapFrame: {
    height: 300,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    overflow: 'hidden',
    backgroundColor: Colors.surfaceContainer,
  },
  map: {
    flex: 1,
  },
  infoCard: {
    backgroundColor: Colors.surface,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    padding: Spacing.lg,
    gap: Spacing.xs,
  },
  infoTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.text,
  },
  infoDescription: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.textSecondary,
  },
});
