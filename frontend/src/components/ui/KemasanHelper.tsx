import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Colors, Radius, Spacing } from '@/constants/theme';
import { formatQuantity, parseDecimalInput } from '@/utils/format';

interface KemasanHelperProps {
  namaKemasan?: string | null;
  isiPerKemasan?: number | null;
  satuanDasar: string;
  onApply: (qty: string) => void;
  disabled?: boolean;
}

export function KemasanHelper({
  namaKemasan,
  isiPerKemasan,
  satuanDasar,
  onApply,
  disabled = false,
}: KemasanHelperProps) {
  const nama = namaKemasan?.trim() ?? '';
  const pengali =
    typeof isiPerKemasan === 'number' && Number.isFinite(isiPerKemasan)
      ? isiPerKemasan
      : 0;
  const isActive =
    Boolean(nama && pengali > 0) &&
    !(pengali === 1 && nama.toLowerCase() === satuanDasar.trim().toLowerCase());

  const [jumlahKemasan, setJumlahKemasan] = useState('1');

  if (!isActive) return null;

  const parsed = parseDecimalInput(jumlahKemasan, 2);
  const isEmpty = jumlahKemasan.trim() === '';
  const validCount =
    !parsed.error && parsed.value !== null && parsed.value > 0;
  const rawConversion =
    validCount && parsed.value !== null
      ? Number((parsed.value * pengali).toFixed(2))
      : null;
  const hasilKonversi =
    rawConversion !== null && rawConversion > 0 ? rawConversion : null;
  const showError = !isEmpty && !validCount;

  const handleApply = () => {
    if (disabled || hasilKonversi === null) return;
    onApply(String(hasilKonversi));
  };

  return (
    <View style={styles.container}>
      <View style={styles.infoRow}>
        <Ionicons name="cube-outline" size={15} color={Colors.primary} />
        <Text style={styles.infoText}>
          1 {nama} = {formatQuantity(pengali)} {satuanDasar}
        </Text>
      </View>

      <View style={styles.controlRow}>
        <View style={[styles.inputGroup, disabled && styles.disabled]}>
          <TextInput
            value={jumlahKemasan}
            onChangeText={setJumlahKemasan}
            placeholder="1"
            placeholderTextColor={Colors.outline}
            keyboardType="decimal-pad"
            editable={!disabled}
            accessibilityLabel={`Jumlah kemasan ${nama}`}
            style={styles.input}
          />
          <Text style={styles.unitText} numberOfLines={1}>
            {nama}
          </Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            hasilKonversi !== null
              ? `Terapkan ${formatQuantity(hasilKonversi)} ${satuanDasar}`
              : 'Terapkan jumlah kemasan'
          }
          disabled={disabled || hasilKonversi === null}
          onPress={handleApply}
          style={({ pressed }) => [
            styles.applyButton,
            pressed && styles.pressed,
            (disabled || hasilKonversi === null) && styles.disabled,
          ]}>
          <Text style={styles.applyText} numberOfLines={1}>
            {hasilKonversi !== null
              ? `Terapkan ${formatQuantity(hasilKonversi)} ${satuanDasar}`
              : 'Terapkan'}
          </Text>
        </Pressable>
      </View>

      {showError ? (
        <Text style={styles.errorText}>
          Jumlah kemasan harus angka lebih dari 0.
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surfaceLow,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  infoText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  controlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  inputGroup: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  input: {
    flex: 1,
    minHeight: 46,
    paddingVertical: 0,
    fontSize: 14,
    fontWeight: '600',
    color: Colors.text,
    fontVariant: ['tabular-nums'],
  },
  unitText: {
    maxWidth: 72,
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  applyButton: {
    flex: 1.4,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.primaryContainer,
  },
  applyText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.primary,
    fontVariant: ['tabular-nums'],
  },
  errorText: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.danger,
  },
  pressed: {
    opacity: 0.85,
  },
  disabled: {
    opacity: 0.6,
  },
});
