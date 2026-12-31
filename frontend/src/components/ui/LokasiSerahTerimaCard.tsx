import { Ionicons } from '@expo/vector-icons';
import * as Linking from 'expo-linking';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';

import { Badge } from '@/components/ui/Badge';
import { Colors, MonoFont, Radius, Spacing } from '@/constants/theme';
import {
  buildGoogleMapsPinUrl,
  calculateHaversineMeters,
  formatCoordinate,
  getJarakSerahTerimaMeta,
} from '@/utils/maps';

interface LokasiSerahTerimaCardProps {
  lat: number;
  lng: number;
  poskoLat: number | null;
  poskoLng: number | null;
}

export function LokasiSerahTerimaCard({
  lat,
  lng,
  poskoLat,
  poskoLng,
}: LokasiSerahTerimaCardProps) {
  const hasPoskoCoordinate =
    poskoLat !== null &&
    poskoLng !== null &&
    Number.isFinite(poskoLat) &&
    Number.isFinite(poskoLng);

  const jarakMeta = hasPoskoCoordinate
    ? getJarakSerahTerimaMeta(
        calculateHaversineMeters(lat, lng, poskoLat, poskoLng)
      )
    : null;

  const handleOpenMaps = async () => {
    try {
      await Linking.openURL(buildGoogleMapsPinUrl(lat, lng));
    } catch {
      Alert.alert(
        'Gagal Membuka Peta',
        'Lokasi serah-terima tidak dapat dibuka di Google Maps saat ini.'
      );
    }
  };

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <Ionicons name="location-outline" size={20} color={Colors.primary} />
        <Text style={styles.title}>Lokasi Serah-Terima</Text>
      </View>

      <View style={styles.coordinateBox}>
        <View style={styles.coordinateRow}>
          <Text style={styles.coordinateLabel}>Latitude</Text>
          <Text style={styles.coordinateValue}>{formatCoordinate(lat)}</Text>
        </View>
        <View style={styles.coordinateRow}>
          <Text style={styles.coordinateLabel}>Longitude</Text>
          <Text style={styles.coordinateValue}>{formatCoordinate(lng)}</Text>
        </View>
      </View>

      {jarakMeta ? (
        <>
          <Badge label={jarakMeta.label} tone={jarakMeta.tone} />
          <Text style={styles.helperText}>
            Soft Audit: jarak dihitung lurus (Haversine) dari koordinat posko
            tujuan.
          </Text>
        </>
      ) : (
        <Text style={styles.helperText}>
          Koordinat posko tujuan belum tersedia sehingga jarak belum dapat
          dihitung.
        </Text>
      )}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Lihat Lokasi Serah-Terima di Google Maps"
        onPress={() => void handleOpenMaps()}
        style={({ pressed }) => [
          styles.button,
          pressed && styles.pressed,
        ]}>
        <Ionicons name="map-outline" size={20} color={Colors.primary} />
        <Text style={styles.buttonText}>Lihat Lokasi Serah-Terima</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  title: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  coordinateBox: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  coordinateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
  },
  coordinateLabel: {
    fontSize: 13,
    color: Colors.textSecondary,
  },
  coordinateValue: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.text,
    fontFamily: MonoFont,
    fontVariant: ['tabular-nums'],
  },
  helperText: {
    fontSize: 12,
    lineHeight: 17,
    color: Colors.textSecondary,
  },
  button: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.primaryContainer,
  },
  buttonText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.primary,
  },
  pressed: {
    opacity: 0.85,
  },
});
