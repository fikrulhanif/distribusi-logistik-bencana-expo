import { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { BrandHeader } from '@/components/BrandHeader';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { getHeaderSubtitle } from '@/utils/user';

interface ModulePlaceholderScreenProps {
  title: string;
  description: string;
  icon: ComponentProps<typeof Ionicons>['name'];
}

export function ModulePlaceholderScreen({
  title,
  description,
  icon,
}: ModulePlaceholderScreenProps) {
  const { user } = useAuth();

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>{title}</Text>
        <View style={styles.card}>
          <View style={styles.iconCircle}>
            <Ionicons name={icon} size={28} color={Colors.primary} />
          </View>
          <Text style={styles.cardTitle}>Modul Sedang Disiapkan</Text>
          <Text style={styles.description}>{description}</Text>
          <Text style={styles.note}>Fitur ini akan segera tersedia untuk operasional lapangan.</Text>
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
    gap: Spacing.lg,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: Colors.text,
    letterSpacing: -0.25,
  },
  card: {
    backgroundColor: Colors.surface,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    padding: Spacing.xl,
    alignItems: 'flex-start',
    gap: Spacing.md,
  },
  iconCircle: {
    width: 56,
    height: 56,
    borderRadius: Radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.primaryContainer,
  },
  cardTitle: {
    fontSize: 18,
    fontWeight: '600',
    color: Colors.text,
  },
  description: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.textSecondary,
  },
  note: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.outline,
  },
});
