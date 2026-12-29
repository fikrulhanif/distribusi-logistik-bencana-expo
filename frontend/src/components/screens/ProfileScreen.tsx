import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { PoskoSummary } from '@/types/auth';
import { getHeaderSubtitle, getRoleLabel } from '@/utils/user';

function getInitials(nama: string): string {
  const parts = nama.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

export function ProfileScreen() {
  const { user, logout } = useAuth();
  const router = useRouter();
  const poskoId = user?.role === 'posko' ? user.posko_id : null;
  const [posko, setPosko] = useState<PoskoSummary | null>(null);
  const [poskoLoading, setPoskoLoading] = useState(poskoId != null);
  const [poskoError, setPoskoError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    if (poskoId == null) return;
    let active = true;
    api
      .get<PoskoSummary[]>('/posko')
      .then(({ data }) => {
        if (!active) return;
        const ownPosko = data.find((item) => item.id === poskoId) ?? null;
        setPosko(ownPosko);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setPoskoError(getApiErrorMessage(error, 'Gagal memuat data posko.'));
      })
      .finally(() => {
        if (active) setPoskoLoading(false);
      });
    return () => {
      active = false;
    };
  }, [poskoId]);

  const performLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      router.replace('/login');
    } finally {
      setLoggingOut(false);
    }
  };

  const handleLogout = () => {
    Alert.alert('Keluar dari Akun', 'Anda yakin ingin keluar dari akun ini?', [
      { text: 'Batal', style: 'cancel' },
      {
        text: 'Keluar',
        style: 'destructive',
        onPress: () => {
          void performLogout();
        },
      },
    ]);
  };

  const headerSubtitle =
    posko?.nama_posko && user?.role === 'posko' ? posko.nama_posko : getHeaderSubtitle(user);

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={headerSubtitle} />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>Profil</Text>

        <View style={styles.card}>
          <View style={styles.identityRow}>
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{getInitials(user?.nama ?? '')}</Text>
            </View>
            <View style={styles.identityText}>
              <Text style={styles.name}>{user?.nama ?? '-'}</Text>
              <View style={styles.roleBadge}>
                <Text style={styles.roleBadgeText}>{getRoleLabel(user?.role)}</Text>
              </View>
            </View>
          </View>

          <View style={styles.divider} />

          <InfoRow label="Nama Lengkap" value={user?.nama ?? '-'} />
          <InfoRow label="Email" value={user?.email ?? '-'} />
          <InfoRow label="Peran" value={getRoleLabel(user?.role)} />
          {user?.no_hp ? <InfoRow label="No. HP" value={user.no_hp} /> : null}
        </View>

        {user?.role === 'posko' ? (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Posko Ditugaskan</Text>
            {poskoLoading ? (
              <View style={styles.inlineStatus}>
                <ActivityIndicator size="small" color={Colors.primary} />
                <Text style={styles.helperText}>Memuat data posko...</Text>
              </View>
            ) : poskoError ? (
              <Text style={styles.errorText}>{poskoError}</Text>
            ) : posko ? (
              <View style={styles.poskoInfo}>
                <Text style={styles.poskoName}>{posko.nama_posko}</Text>
                <Text style={styles.helperText}>{posko.alamat}</Text>
              </View>
            ) : (
              <Text style={styles.helperText}>
                {poskoId != null ? `Posko ID #${poskoId}` : 'Belum ada posko yang ditugaskan.'}
              </Text>
            )}
          </View>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Keluar dari akun"
          disabled={loggingOut}
          onPress={handleLogout}
          style={({ pressed }) => [
            styles.logoutButton,
            pressed && styles.pressed,
            loggingOut && styles.disabled,
          ]}>
          {loggingOut ? (
            <ActivityIndicator size="small" color={Colors.danger} />
          ) : (
            <Ionicons name="log-out-outline" size={20} color={Colors.danger} />
          )}
          <Text style={styles.logoutText}>Keluar</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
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
    paddingBottom: Spacing.section,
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
    padding: Spacing.lg,
    gap: Spacing.md,
  },
  identityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
  },
  avatar: {
    width: 56,
    height: 56,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.primaryContainer,
  },
  avatarText: {
    fontSize: 20,
    fontWeight: '700',
    color: Colors.onPrimaryContainer,
  },
  identityText: {
    flex: 1,
    gap: Spacing.xs,
    alignItems: 'flex-start',
  },
  name: {
    fontSize: 18,
    fontWeight: '600',
    color: Colors.text,
  },
  roleBadge: {
    backgroundColor: Colors.surfaceLow,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.sm,
    paddingVertical: Spacing.xs,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
  },
  roleBadgeText: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  divider: {
    height: 1,
    backgroundColor: Colors.outlineVariant,
  },
  infoRow: {
    gap: 2,
  },
  infoLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.outline,
  },
  infoValue: {
    fontSize: 15,
    fontWeight: '500',
    color: Colors.text,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.text,
  },
  inlineStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  poskoInfo: {
    gap: Spacing.xs,
  },
  poskoName: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.text,
  },
  helperText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  errorText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.danger,
  },
  logoutButton: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.danger,
    backgroundColor: Colors.surface,
  },
  logoutText: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.danger,
  },
  pressed: {
    opacity: 0.8,
  },
  disabled: {
    opacity: 0.6,
  },
});
