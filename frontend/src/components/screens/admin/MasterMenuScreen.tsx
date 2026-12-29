import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useMemo, useRef, useState, type ComponentProps } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { BrandHeader } from '@/components/BrandHeader';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type {
  BarangLogistik,
  Donatur,
  KategoriBarang,
  Posko,
  UserAccount,
} from '@/types/admin';
import { getHeaderSubtitle } from '@/utils/user';

interface MasterCounts {
  barang: number;
  posko: number;
  donatur: number;
  kategori: number;
  user: number;
}

const INITIAL_COUNTS: MasterCounts = {
  barang: 0,
  posko: 0,
  donatur: 0,
  kategori: 0,
  user: 0,
};

interface MasterMenuItem {
  key: string;
  title: string;
  detail: string;
  unit: string;
  icon: ComponentProps<typeof Ionicons>['name'];
  route: Href;
  count: number;
}

export function MasterMenuScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const hasLoadedRef = useRef(false);
  const [counts, setCounts] = useState<MasterCounts>(INITIAL_COUNTS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const loadCounts = useCallback(async (showLoader: boolean) => {
    if (showLoader) setLoading(true);
    try {
      const [barangRes, poskoRes, donaturRes, kategoriRes, userRes] = await Promise.all([
        api.get<BarangLogistik[]>('/barang'),
        api.get<Posko[]>('/posko'),
        api.get<Donatur[]>('/donatur'),
        api.get<KategoriBarang[]>('/kategori'),
        api.get<UserAccount[]>('/users'),
      ]);
      setCounts({
        barang: barangRes.data.length,
        posko: poskoRes.data.length,
        donatur: donaturRes.data.length,
        kategori: kategoriRes.data.length,
        user: userRes.data.filter((item) => item.is_active).length,
      });
      setError(null);
      hasLoadedRef.current = true;
    } catch (err) {
      setError(getApiErrorMessage(err, 'Gagal memuat ringkasan data master.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadCounts(!hasLoadedRef.current);
    }, [loadCounts])
  );

  const menuItems = useMemo<MasterMenuItem[]>(
    () => [
      {
        key: 'barang',
        title: 'Barang Logistik',
        count: counts.barang,
        unit: 'item aktif',
        detail: 'Satuan & kebutuhan',
        icon: 'cube-outline',
        route: '/master-barang' as Href,
      },
      {
        key: 'posko',
        title: 'Data Posko Bencana',
        count: counts.posko,
        unit: 'posko aktif',
        detail: 'Titik koordinat peta',
        icon: 'location-outline',
        route: '/master-posko' as Href,
      },
      {
        key: 'donatur',
        title: 'Data Donatur',
        count: counts.donatur,
        unit: 'donatur aktif',
        detail: 'Instansi, komunitas & individu',
        icon: 'heart-outline',
        route: '/master-donatur' as Href,
      },
      {
        key: 'kategori',
        title: 'Kategori Logistik',
        count: counts.kategori,
        unit: 'kategori aktif',
        detail: 'Pengelompokan barang',
        icon: 'grid-outline',
        route: '/master-kategori' as Href,
      },
      {
        key: 'user',
        title: 'Manajemen User',
        count: counts.user,
        unit: 'akun aktif',
        detail: 'Admin, Posko, Relawan',
        icon: 'people-outline',
        route: '/master-user' as Href,
      },
    ],
    [counts]
  );

  const filteredItems = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return menuItems;
    return menuItems.filter((item) =>
      `${item.title} ${item.detail} ${item.unit}`.toLowerCase().includes(keyword)
    );
  }, [menuItems, search]);

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Master Data</Text>
        <Text style={styles.subtitle}>
          Kelola referensi barang logistik, posko, donatur, dan akun petugas.
        </Text>

        <View style={styles.searchBox}>
          <Ionicons name="search" size={20} color={Colors.outline} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Cari barang, posko, atau petugas..."
            placeholderTextColor={Colors.outline}
            style={styles.searchInput}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Cari menu master"
          />
        </View>

        {loading ? <LoadingState message="Memuat data master..." /> : null}

        {error ? <ErrorState message={error} onRetry={() => void loadCounts(true)} /> : null}

        {!loading && !error ? (
          filteredItems.length === 0 ? (
            <EmptyState
              icon="search-outline"
              title="Menu Tidak Ditemukan"
              message="Ubah kata kunci pencarian untuk menemukan menu master yang dicari."
            />
          ) : (
            <View style={styles.menuList}>
              {filteredItems.map((item) => (
                <Pressable
                  key={item.key}
                  accessibilityRole="button"
                  accessibilityLabel={item.title}
                  onPress={() => router.push(item.route)}
                  style={({ pressed }) => [styles.menuCard, pressed && styles.pressed]}>
                  <View style={styles.iconBox}>
                    <Ionicons name={item.icon} size={24} color={Colors.primary} />
                  </View>
                  <View style={styles.menuTextBlock}>
                    <Text style={styles.menuTitle}>{item.title}</Text>
                    <Text style={styles.menuDescription}>
                      {item.count} {item.unit} · {item.detail}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={22} color={Colors.textSecondary} />
                </Pressable>
              ))}
            </View>
          )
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
    marginTop: -Spacing.sm,
  },
  searchBox: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surface,
  },
  searchInput: {
    flex: 1,
    minHeight: 48,
    fontSize: 14,
    color: Colors.text,
  },
  menuList: {
    gap: Spacing.md,
  },
  menuCard: {
    minHeight: 92,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  pressed: {
    opacity: 0.8,
  },
  iconBox: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.lg,
    backgroundColor: Colors.primaryContainer,
  },
  menuTextBlock: {
    flex: 1,
    gap: 4,
  },
  menuTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.text,
  },
  menuDescription: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
});
