import { StyleSheet, Text, View } from 'react-native';

import { Colors, Radius, Spacing } from '@/constants/theme';

export type BadgeTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger';

interface BadgeProps {
  label: string;
  tone?: BadgeTone;
}

const TONE_STYLES: Record<
  BadgeTone,
  { backgroundColor: string; borderColor: string; color: string }
> = {
  neutral: {
    backgroundColor: Colors.surfaceLow,
    borderColor: Colors.outlineVariant,
    color: Colors.textSecondary,
  },
  primary: {
    backgroundColor: Colors.primaryContainer,
    borderColor: Colors.primaryContainer,
    color: Colors.onPrimaryContainer,
  },
  success: {
    backgroundColor: Colors.successContainer,
    borderColor: Colors.successContainer,
    color: Colors.onSuccessContainer,
  },
  warning: {
    backgroundColor: Colors.warningContainer,
    borderColor: Colors.warningContainer,
    color: Colors.onWarningContainer,
  },
  danger: {
    backgroundColor: Colors.danger,
    borderColor: Colors.danger,
    color: Colors.onPrimary,
  },
};

export function Badge({ label, tone = 'neutral' }: BadgeProps) {
  const palette = TONE_STYLES[tone];
  return (
    <View
      style={[
        styles.badge,
        { backgroundColor: palette.backgroundColor, borderColor: palette.borderColor },
      ]}>
      <Text style={[styles.text, { color: palette.color }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: 'flex-start',
    paddingHorizontal: Spacing.sm,
    paddingVertical: 4,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  text: {
    fontSize: 12,
    fontWeight: '700',
  },
});
