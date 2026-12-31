import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Colors, Radius, Spacing } from '@/constants/theme';

interface DraftBannerProps {
  onRemove: () => void;
  disabled?: boolean;
}

export function DraftBanner({ onRemove, disabled = false }: DraftBannerProps) {
  return (
    <View style={styles.banner} accessibilityLiveRegion="polite">
      <Ionicons name="document-text-outline" size={18} color={Colors.onPrimaryContainer} />
      <Text style={styles.text}>Draf sebelumnya dipulihkan</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Hapus Draf"
        disabled={disabled}
        onPress={onRemove}
        style={({ pressed }) => [
          styles.removeButton,
          pressed && styles.pressed,
          disabled && styles.disabled,
        ]}>
        <Ionicons name="trash-outline" size={15} color={Colors.primary} />
        <Text style={styles.removeText}>Hapus Draf</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingLeft: Spacing.md,
    paddingRight: Spacing.xs,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.primaryContainer,
  },
  text: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
    color: Colors.onPrimaryContainer,
  },
  removeButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.sm,
  },
  removeText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.primary,
  },
  pressed: {
    opacity: 0.85,
  },
  disabled: {
    opacity: 0.6,
  },
});
