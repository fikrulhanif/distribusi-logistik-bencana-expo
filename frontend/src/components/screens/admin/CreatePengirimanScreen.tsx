import { Ionicons } from '@expo/vector-icons';
import { isAxiosError } from 'axios';
import { randomUUID } from 'expo-crypto';
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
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
import { BackLink } from '@/components/ui/BackLink';
import { Badge } from '@/components/ui/Badge';
import { FormInput } from '@/components/ui/FormInput';
import { KemasanHelper } from '@/components/ui/KemasanHelper';
import { SelectField, type SelectOption } from '@/components/ui/SelectField';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import type { BarangLogistik, PoskoPetaItem, UserAccount } from '@/types/admin';
import type { PengirimanPosko, PermintaanPosko } from '@/types/posko';
import {
  formatDateTime,
  formatQuantity,
  formatScore,
  parseDecimalInput,
} from '@/utils/format';
import { getPermintaanStatusMeta, getUrgencyMeta } from '@/utils/posko';
import { getHeaderSubtitle } from '@/utils/user';

interface DraftItem {
  key: string;
  barangId: number | null;
  qty: string;
}

function createDraftItem(): DraftItem {
  return { key: randomUUID(), barangId: null, qty: '' };
}

const QUICK_REASON_PRESETS = [
  'Memenuhi permintaan posko yang disetujui',
  'Akses ke posko prioritas terputus',
  'Stok sesuai kebutuhan posko ini',
  'Efisiensi rute armada searah',
];

function buildAutoPrefillAlasan(permintaanId: number): string {
  return `Memenuhi permintaan posko #${permintaanId} yang telah disetujui`;
}

function computeTopRecommendation(poskoList: PoskoPetaItem[]): {
  topPosko: PoskoPetaItem | null;
  topRecommendedIds: Set<number>;
} {
  const deficitPoskos = poskoList.filter(
    (posko) => posko.rincian_bobot.s_defisit > 0
  );
  const topCandidate = deficitPoskos[0] ?? null;
  const topScore = topCandidate?.skor_prioritas ?? null;
  const recommendedIds = new Set<number>();
  if (topCandidate && topScore !== null) {
    for (const posko of deficitPoskos) {
      if (Math.abs(posko.skor_prioritas - topScore) < 0.0001) {
        recommendedIds.add(posko.id);
      }
    }
  }
  return {
    topPosko: topCandidate ?? (poskoList.length > 0 ? poskoList[0] : null),
    topRecommendedIds: recommendedIds,
  };
}

function isEligiblePermintaan(item: PermintaanPosko): boolean {
  return (
    (item.status === 'disetujui' || item.status === 'diproses_sebagian') &&
    item.semua_sudah_dialokasikan !== true
  );
}

function computeSisaPermintaan(
  permintaan: PermintaanPosko,
  barangId: number,
  semuaPengiriman: PengirimanPosko[]
): number {
  const detail = permintaan.items.find((item) => item.barang_id === barangId);
  if (!detail) return 0;
  if (typeof detail.qty_sisa === 'number' && Number.isFinite(detail.qty_sisa)) {
    return detail.qty_sisa > 0 ? Number(detail.qty_sisa.toFixed(2)) : 0;
  }

  let delivered = 0;
  let transit = 0;
  for (const pengiriman of semuaPengiriman) {
    if (pengiriman.permintaan_id !== permintaan.id) continue;
    for (const item of pengiriman.items) {
      if (item.barang_id !== barangId) continue;
      if (pengiriman.status === 'dalam_perjalanan') {
        transit += item.qty_kirim;
      } else if (
        pengiriman.status === 'terkirim_utuh' ||
        pengiriman.status === 'terkirim_sebagian'
      ) {
        delivered += item.qty_diterima ?? 0;
      }
    }
  }

  const sisa = detail.qty_minta - delivered - transit;
  return sisa > 0 ? Number(sisa.toFixed(2)) : 0;
}

function formatQtyInput(value: number): string {
  return String(Number(value.toFixed(2)));
}

function buildPermintaanDraftItems(
  permintaan: PermintaanPosko,
  barangList: BarangLogistik[],
  semuaPengiriman: PengirimanPosko[]
): DraftItem[] {
  const barangMap = new Map(barangList.map((barang) => [barang.id, barang]));
  const rows: DraftItem[] = [];

  for (const detail of permintaan.items) {
    const barang = barangMap.get(detail.barang_id);
    if (!barang) continue;
    const sisa = computeSisaPermintaan(
      permintaan,
      detail.barang_id,
      semuaPengiriman
    );
    if (sisa <= 0) continue;
    const allowed = Math.min(sisa, barang.stok_gudang);
    rows.push({
      key: randomUUID(),
      barangId: detail.barang_id,
      qty: allowed > 0 ? formatQtyInput(allowed) : '',
    });
  }

  return rows.length > 0 ? rows : [createDraftItem()];
}

export function CreatePengirimanScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const params = useLocalSearchParams<{ permintaan_id?: string }>();
  const rawPermintaanParam = params.permintaan_id;
  const paramPermintaanId = useMemo(() => {
    if (!rawPermintaanParam) return null;
    const parsed = Number(rawPermintaanParam);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }, [rawPermintaanParam]);

  const requestSeqRef = useRef(0);
  const hasLoadedRef = useRef(false);
  const lastPrefillParamRef = useRef<number | null>(null);

  const [poskoList, setPoskoList] = useState<PoskoPetaItem[]>([]);
  const [relawanList, setRelawanList] = useState<UserAccount[]>([]);
  const [barangList, setBarangList] = useState<BarangLogistik[]>([]);
  const [permintaanList, setPermintaanList] = useState<PermintaanPosko[]>([]);
  const [pengirimanList, setPengirimanList] = useState<PengirimanPosko[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [clientRequestId, setClientRequestId] = useState(() => randomUUID());
  const [poskoId, setPoskoId] = useState<number | null>(null);
  const [relawanId, setRelawanId] = useState<number | null>(null);
  const [permintaanId, setPermintaanId] = useState<number | null>(null);
  const [alasanOverride, setAlasanOverride] = useState('');
  const [alasanIsAuto, setAlasanIsAuto] = useState(false);
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const [items, setItems] = useState<DraftItem[]>(() => [createDraftItem()]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [idConflict, setIdConflict] = useState(false);

  const loadOptions = useCallback(
    async (showLoader: boolean) => {
      const requestId = requestSeqRef.current + 1;
      requestSeqRef.current = requestId;
      if (showLoader) setLoading(true);
      try {
        const [poskoRes, relawanRes, barangRes, permintaanRes, pengirimanRes] =
          await Promise.all([
            api.get<PoskoPetaItem[]>('/posko/peta'),
            api.get<UserAccount[]>('/relawan'),
            api.get<BarangLogistik[]>('/barang'),
            api.get<PermintaanPosko[]>('/permintaan-posko'),
            api.get<PengirimanPosko[]>('/pengiriman'),
          ]);
        if (requestSeqRef.current !== requestId) return;

        const eligiblePermintaan = permintaanRes.data.filter(isEligiblePermintaan);
        setPoskoList(poskoRes.data);
        setRelawanList(relawanRes.data);
        setBarangList(barangRes.data);
        setPermintaanList(eligiblePermintaan);
        setPengirimanList(pengirimanRes.data);
        setError(null);
        hasLoadedRef.current = true;
        setLoadedOnce(true);

        if (
          paramPermintaanId !== null &&
          lastPrefillParamRef.current !== paramPermintaanId
        ) {
          lastPrefillParamRef.current = paramPermintaanId;
          const found = eligiblePermintaan.find(
            (item) => item.id === paramPermintaanId
          );
          if (!found) {
            const rawPermintaan = permintaanRes.data.find(
              (item) => item.id === paramPermintaanId
            );
            setPermintaanId(null);
            setItems([createDraftItem()]);
            if (!rawPermintaan) {
              setFormError(
                `Permintaan #${paramPermintaanId} tidak ditemukan atau sudah dihapus.`
              );
            } else if (
              rawPermintaan.semua_sudah_dialokasikan &&
              (rawPermintaan.status === 'disetujui' ||
                rawPermintaan.status === 'diproses_sebagian')
            ) {
              setFormError(
                `Seluruh barang pada permintaan #${paramPermintaanId} sudah dibuatkan surat jalan dan sedang dalam perjalanan. Tidak ada sisa barang yang dapat dikirim; pantau progresnya melalui menu Distribusi.`
              );
            } else {
              const statusLabel = getPermintaanStatusMeta(
                rawPermintaan.status
              ).label;
              setFormError(
                `Permintaan #${paramPermintaanId} tidak dapat ditautkan karena berstatus ${statusLabel}.`
              );
            }
          } else if (!poskoRes.data.some((posko) => posko.id === found.posko_id)) {
            setFormError(
              `Posko untuk permintaan #${paramPermintaanId} sudah tidak aktif.`
            );
          } else {
            setFormError(null);
            setPoskoId(found.posko_id);
            setPermintaanId(found.id);
            setItems(
              buildPermintaanDraftItems(
                found,
                barangRes.data,
                pengirimanRes.data
              )
            );
            const { topRecommendedIds: recommendedIds } =
              computeTopRecommendation(poskoRes.data);
            const needsOverride =
              recommendedIds.size > 0 && !recommendedIds.has(found.posko_id);
            if (needsOverride) {
              setAlasanOverride(buildAutoPrefillAlasan(found.id));
              setAlasanIsAuto(true);
              setOverrideError(null);
            } else {
              setAlasanOverride('');
              setAlasanIsAuto(false);
            }
          }
        }
      } catch (err) {
        if (requestSeqRef.current !== requestId) return;
        setError(getApiErrorMessage(err, 'Gagal memuat data pilihan pengiriman.'));
      } finally {
        if (requestSeqRef.current === requestId) setLoading(false);
      }
    },
    [paramPermintaanId]
  );

  useFocusEffect(
    useCallback(() => {
      void loadOptions(!hasLoadedRef.current);
      return () => {
        requestSeqRef.current += 1;
        lastPrefillParamRef.current = null;
      };
    }, [loadOptions])
  );

  const barangMap = useMemo(
    () => new Map(barangList.map((barang) => [barang.id, barang])),
    [barangList]
  );

  const selectedPosko = useMemo(
    () => poskoList.find((posko) => posko.id === poskoId) ?? null,
    [poskoList, poskoId]
  );

  const { topPosko, topRecommendedIds } = useMemo(
    () => computeTopRecommendation(poskoList),
    [poskoList]
  );

  const isOverride = Boolean(
    selectedPosko &&
      topRecommendedIds.size > 0 &&
      !topRecommendedIds.has(selectedPosko.id)
  );

  const linkedPermintaan = useMemo(() => {
    if (permintaanId === null) return null;
    return (
      permintaanList.find(
        (item) => item.id === permintaanId && item.posko_id === poskoId
      ) ?? null
    );
  }, [permintaanId, poskoId, permintaanList]);

  const poskoPermintaan = useMemo(() => {
    if (poskoId === null) return [];
    return permintaanList.filter((item) => item.posko_id === poskoId);
  }, [permintaanList, poskoId]);

  const poskoOptions = useMemo<SelectOption[]>(
    () =>
      poskoList.map((posko, index) => {
        const urgency = getUrgencyMeta(posko.status_urgensi);
        const descriptionParts = [
          `Peringkat #${index + 1}`,
          `Skor ${formatScore(posko.skor_prioritas)}`,
          urgency.label,
        ];
        if (topRecommendedIds.has(posko.id)) {
          descriptionParts.push('Rekomendasi Teratas');
        }
        return {
          value: posko.id,
          label: posko.nama_posko,
          description: descriptionParts.join(' · '),
        };
      }),
    [poskoList, topRecommendedIds]
  );

  const relawanOptions = useMemo<SelectOption[]>(() => {
    const activeCountByRelawan = new Map<number, number>();
    for (const pengiriman of pengirimanList) {
      if (pengiriman.status !== 'dalam_perjalanan') continue;
      activeCountByRelawan.set(
        pengiriman.relawan_id,
        (activeCountByRelawan.get(pengiriman.relawan_id) ?? 0) + 1
      );
    }
    const sortedRelawan = [...relawanList].sort((a, b) => {
      const countA = activeCountByRelawan.get(a.id) ?? 0;
      const countB = activeCountByRelawan.get(b.id) ?? 0;
      if (countA !== countB) return countA - countB;
      const nameCompare = a.nama.localeCompare(b.nama, 'id');
      if (nameCompare !== 0) return nameCompare;
      return a.id - b.id;
    });
    return sortedRelawan.map((relawan) => {
      const activeCount = activeCountByRelawan.get(relawan.id) ?? 0;
      const statusLabel =
        activeCount === 0
          ? 'Siap ditugaskan'
          : `Sedang antar ${activeCount} pengiriman`;
      const contactLabel = relawan.no_hp
        ? `No. HP: ${relawan.no_hp}`
        : relawan.email;
      return {
        value: relawan.id,
        label: relawan.nama,
        description: contactLabel
          ? `${statusLabel} · ${contactLabel}`
          : statusLabel,
      };
    });
  }, [relawanList, pengirimanList]);

  const permintaanOptions = useMemo<SelectOption[]>(() => {
    const linkedOptions: SelectOption[] = poskoPermintaan.map((item) => {
      const statusMeta = getPermintaanStatusMeta(item.status);
      const ringkasBarang = item.items
        .map((detail) => detail.nama_barang)
        .join(', ');
      return {
        value: item.id,
        label: `Permintaan #${item.id} (${ringkasBarang})`,
        description: `${statusMeta.label} · Diajukan ${formatDateTime(item.tgl_minta)}`,
      };
    });
    return [
      {
        value: 0,
        label: 'Tanpa Tautan Permintaan',
        description: 'Buat pengiriman tanpa referensi permintaan posko.',
      },
      ...linkedOptions,
    ];
  }, [poskoPermintaan]);

  const barangOptions = useMemo<SelectOption[]>(() => {
    if (linkedPermintaan) {
      const options: SelectOption[] = [];
      for (const detail of linkedPermintaan.items) {
        const barang = barangMap.get(detail.barang_id);
        if (!barang) continue;
        const sisa = computeSisaPermintaan(
          linkedPermintaan,
          detail.barang_id,
          pengirimanList
        );
        if (sisa <= 0) continue;
        options.push({
          value: barang.id,
          label: `${barang.nama_barang} (${barang.satuan_dasar})`,
          description: `Sisa permintaan: ${formatQuantity(sisa)} ${barang.satuan_dasar} · Stok gudang: ${formatQuantity(barang.stok_gudang)} ${barang.satuan_dasar}`,
        });
      }
      return options;
    }
    return barangList.map((barang) => ({
      value: barang.id,
      label: `${barang.nama_barang} (${barang.satuan_dasar})`,
      description: `Stok gudang: ${formatQuantity(barang.stok_gudang)} ${barang.satuan_dasar}`,
    }));
  }, [linkedPermintaan, barangMap, pengirimanList, barangList]);

  const canAddItem = linkedPermintaan
    ? items.length < barangOptions.length
    : true;

  const noMasterData =
    loadedOnce &&
    (poskoList.length === 0 ||
      relawanList.length === 0 ||
      barangList.length === 0);

  const handlePoskoChange = (value: string | number) => {
    const nextId = Number(value);
    if (nextId === poskoId) return;
    setPoskoId(nextId);
    setPermintaanId(null);
    setItems([createDraftItem()]);
    setAlasanIsAuto(false);
    setAlasanOverride('');
    setOverrideError(null);
    if (formError) setFormError(null);
  };

  const handlePermintaanChange = (value: string | number) => {
    const nextId = Number(value);
    if (nextId === permintaanId) return;
    if (nextId === 0) {
      if (permintaanId !== null) {
        setPermintaanId(null);
        setItems([createDraftItem()]);
      }
      if (alasanIsAuto) {
        setAlasanOverride('');
        setAlasanIsAuto(false);
      }
      if (formError) setFormError(null);
      return;
    }
    const linked = poskoPermintaan.find((item) => item.id === nextId);
    if (!linked) return;
    setPermintaanId(linked.id);
    setItems(buildPermintaanDraftItems(linked, barangList, pengirimanList));
    if (
      isOverride &&
      (alasanIsAuto || alasanOverride.trim() === '')
    ) {
      setAlasanOverride(buildAutoPrefillAlasan(linked.id));
      setAlasanIsAuto(true);
      setOverrideError(null);
    }
    if (formError) setFormError(null);
  };

  const updateItem = (key: string, patch: Partial<DraftItem>) => {
    setItems((current) =>
      current.map((item) => (item.key === key ? { ...item, ...patch } : item))
    );
    if (formError) setFormError(null);
  };

  const addItem = () => {
    if (!canAddItem) return;
    setItems((current) => [...current, createDraftItem()]);
    if (formError) setFormError(null);
  };

  const removeItem = (key: string) => {
    setItems((current) =>
      current.length <= 1
        ? current
        : current.filter((item) => item.key !== key)
    );
    if (formError) setFormError(null);
  };

  const handleResetTransactionId = () => {
    Alert.alert(
      'Buat Transaksi Baru',
      'ID permintaan lama sudah tercatat di server dengan isi yang berbeda. Buat ID transaksi baru agar isi form saat ini dapat dikirim ulang?',
      [
        { text: 'Batal', style: 'cancel' },
        {
          text: 'Buat Transaksi Baru',
          onPress: () => {
            setClientRequestId(randomUUID());
            setIdConflict(false);
            setFormError(null);
          },
        },
      ]
    );
  };

  const handleSubmit = async () => {
    if (saving) return;
    setFormError(null);
    setOverrideError(null);

    if (poskoId === null || !selectedPosko) {
      setFormError('Pilih posko tujuan terlebih dahulu.');
      return;
    }
    if (relawanId === null) {
      setFormError('Pilih relawan pengantar aktif terlebih dahulu.');
      return;
    }
    if (permintaanId !== null && !linkedPermintaan) {
      setFormError(
        'Permintaan yang ditautkan sudah tidak tersedia. Pilih ulang tautan permintaan.'
      );
      return;
    }

    const trimmedOverride = alasanOverride.trim();
    if (isOverride && !trimmedOverride) {
      const message =
        'Alasan memilih posko ini wajib diisi jika memilih posko di luar rekomendasi teratas.';
      setOverrideError(message);
      setFormError(message);
      return;
    }
    if (items.length === 0) {
      setFormError('Tambahkan minimal satu barang kirim.');
      return;
    }

    const parsedItems: { barang_id: number; qty_kirim: number }[] = [];
    const seenBarang = new Set<number>();

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (item.barangId === null) {
        setFormError(`Pilih barang pada baris ${index + 1}.`);
        return;
      }
      if (seenBarang.has(item.barangId)) {
        setFormError('Barang yang sama tidak boleh dipilih lebih dari sekali.');
        return;
      }
      const barang = barangMap.get(item.barangId);
      if (!barang) {
        setFormError(`Barang pada baris ${index + 1} tidak ditemukan.`);
        return;
      }
      if (
        linkedPermintaan &&
        !linkedPermintaan.items.some(
          (detail) => detail.barang_id === item.barangId
        )
      ) {
        setFormError(
          `Barang pada baris ${index + 1} tidak termasuk permintaan yang ditautkan.`
        );
        return;
      }
      const parsedQty = parseDecimalInput(item.qty, 2);
      if (
        parsedQty.error ||
        parsedQty.value === null ||
        parsedQty.value <= 0
      ) {
        setFormError(
          `Jumlah kirim pada baris ${index + 1} harus lebih dari 0.`
        );
        return;
      }
      if (parsedQty.value > barang.stok_gudang) {
        setFormError(
          `Jumlah ${barang.nama_barang} melebihi stok gudang (${formatQuantity(barang.stok_gudang)} ${barang.satuan_dasar}).`
        );
        return;
      }
      if (linkedPermintaan) {
        const sisa = computeSisaPermintaan(
          linkedPermintaan,
          item.barangId,
          pengirimanList
        );
        if (parsedQty.value > sisa) {
          setFormError(
            `Jumlah ${barang.nama_barang} melebihi sisa permintaan (${formatQuantity(sisa)} ${barang.satuan_dasar}).`
          );
          return;
        }
      }
      seenBarang.add(item.barangId);
      parsedItems.push({
        barang_id: item.barangId,
        qty_kirim: parsedQty.value,
      });
    }

    setSaving(true);
    try {
      const { data } = await api.post<PengirimanPosko>('/pengiriman', {
        client_request_id: clientRequestId,
        posko_id: poskoId,
        relawan_id: relawanId,
        permintaan_id: permintaanId,
        alasan_override: isOverride ? trimmedOverride : null,
        items: parsedItems,
      });

      setClientRequestId(randomUUID());
      lastPrefillParamRef.current = null;
      setPoskoId(null);
      setRelawanId(null);
      setPermintaanId(null);
      setAlasanIsAuto(false);
      setAlasanOverride('');
      setOverrideError(null);
      setItems([createDraftItem()]);
      setIdConflict(false);
      setFormError(null);
      setSaving(false);

      router.push(`/detail-pengiriman?id=${data.id}` as Href);
    } catch (err) {
      const message = getApiErrorMessage(err, 'Gagal membuat pengiriman.');
      const isConflict =
        isAxiosError(err) && err.response?.status === 409;
      if (
        isConflict &&
        message.toLowerCase().includes('client_request_id')
      ) {
        setIdConflict(true);
      }
      setFormError(message);
    } finally {
      setSaving(false);
    }
  };

  const topUrgency = getUrgencyMeta(topPosko?.status_urgensi);

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled">
        <BackLink fallbackHref={'/distribusi' as Href} />
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Buat Pengiriman</Text>
          <Text style={styles.subtitle}>
            Tugaskan relawan pengantar dan alokasikan stok gudang ke posko
            tujuan.
          </Text>
        </View>

        {loading && !loadedOnce ? (
          <LoadingState message="Memuat pilihan posko, relawan, dan stok..." />
        ) : null}

        {!loading && error && !loadedOnce ? (
          <ErrorState message={error} onRetry={() => void loadOptions(true)} />
        ) : null}

        {loadedOnce ? (
          <>
            {error ? (
              <ErrorState message={error} onRetry={() => void loadOptions(true)} />
            ) : null}

            {noMasterData ? (
              <EmptyState
                icon="cube-outline"
                title="Data Belum Lengkap"
                message="Pastikan minimal satu posko aktif, satu relawan aktif, dan satu barang logistik aktif tersedia sebelum membuat pengiriman."
              />
            ) : (
              <>
                <View style={styles.formCard}>
                  <SelectField
                    label="Posko Tujuan"
                    placeholder="Pilih posko tujuan"
                    value={poskoId}
                    options={poskoOptions}
                    onSelect={handlePoskoChange}
                    searchable
                    modalTitle="Pilih Posko Tujuan"
                    searchPlaceholder="Cari nama atau alamat posko..."
                    emptyMessage="Belum ada posko aktif."
                    disabled={saving}
                    helper={
                      !topPosko
                        ? undefined
                        : topRecommendedIds.size > 0
                          ? `Rekomendasi teratas: ${topPosko.nama_posko} (Skor ${formatScore(topPosko.skor_prioritas)} · ${topUrgency.label}).`
                          : `Skor prioritas tertinggi saat ini: ${topPosko.nama_posko} (Skor ${formatScore(topPosko.skor_prioritas)} · ${topUrgency.label}).`
                    }
                  />

                  {selectedPosko ? (
                    <View style={styles.poskoSummary}>
                      <View style={styles.poskoSummaryHeader}>
                        <Text style={styles.poskoSummaryTitle}>
                          {selectedPosko.nama_posko}
                        </Text>
                        <Badge
                          label={`Skor ${formatScore(selectedPosko.skor_prioritas)} · ${getUrgencyMeta(selectedPosko.status_urgensi).label}`}
                          tone={getUrgencyMeta(selectedPosko.status_urgensi).tone}
                        />
                      </View>
                      <Text style={styles.poskoSummaryMeta}>
                        {selectedPosko.alamat} ·{' '}
                        {formatQuantity(selectedPosko.jml_pengungsi, 0)} Pengungsi
                      </Text>
                    </View>
                  ) : null}

                  {isOverride && topPosko ? (
                    <View style={styles.overrideBox}>
                      <View style={styles.overrideHeader}>
                        <Ionicons
                          name="warning-outline"
                          size={18}
                          color={Colors.onWarningContainer}
                        />
                        <Text style={styles.overrideTitle}>
                          Catatan Penyesuaian Prioritas
                        </Text>
                      </View>
                      <Text style={styles.overrideHint}>
                        Posko {topPosko.nama_posko} saat ini memiliki skor
                        prioritas lebih tinggi (Skor{' '}
                        {formatScore(topPosko.skor_prioritas)} ·{' '}
                        {topUrgency.label}). Sertakan alasan singkat mengapa
                        pengiriman ini didahulukan ke posko terpilih.
                      </Text>
                      <View style={styles.presetList}>
                        {QUICK_REASON_PRESETS.map((preset) => (
                          <Pressable
                            key={preset}
                            accessibilityRole="button"
                            accessibilityLabel={`Pilih alasan: ${preset}`}
                            disabled={saving}
                            onPress={() => {
                              setAlasanIsAuto(false);
                              setAlasanOverride(preset);
                              if (overrideError) setOverrideError(null);
                              if (formError) setFormError(null);
                            }}
                            style={({ pressed }) => [
                              styles.presetChip,
                              alasanOverride.trim() === preset &&
                                styles.presetChipSelected,
                              pressed && styles.pressed,
                              saving && styles.disabled,
                            ]}>
                            <Text
                              style={[
                                styles.presetChipText,
                                alasanOverride.trim() === preset &&
                                  styles.presetChipTextSelected,
                              ]}>
                              {preset}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                      <FormInput
                        label="Alasan Memilih Posko Ini"
                        value={alasanOverride}
                        onChangeText={(value) => {
                          if (alasanIsAuto) setAlasanIsAuto(false);
                          setAlasanOverride(value);
                          if (overrideError) setOverrideError(null);
                          if (formError) setFormError(null);
                        }}
                        placeholder="Contoh: akses menuju posko rekomendasi terputus banjir"
                        helper="Wajib diisi saat memilih posko di luar rekomendasi teratas."
                        multiline
                        editable={!saving}
                        error={overrideError}
                      />
                    </View>
                  ) : null}

                  <SelectField
                    label="Relawan Pengantar Aktif"
                    placeholder="Pilih relawan pengantar"
                    value={relawanId}
                    options={relawanOptions}
                    onSelect={(value) => {
                      setRelawanId(Number(value));
                      if (formError) setFormError(null);
                    }}
                    searchable
                    modalTitle="Pilih Relawan Pengantar"
                    searchPlaceholder="Cari nama relawan..."
                    emptyMessage="Belum ada relawan aktif."
                    disabled={saving}
                  />

                  <SelectField
                    label="Tautkan Permintaan Posko (Opsional)"
                    placeholder="Pilih permintaan posko"
                    value={permintaanId ?? 0}
                    options={permintaanOptions}
                    onSelect={handlePermintaanChange}
                    searchable
                    modalTitle="Tautkan Permintaan Posko"
                    searchPlaceholder="Cari permintaan posko..."
                    disabled={saving || poskoId === null}
                    helper={
                      poskoId === null
                        ? 'Pilih posko tujuan terlebih dahulu untuk menautkan permintaan.'
                        : poskoPermintaan.length === 0
                          ? 'Belum ada permintaan disetujui untuk posko ini. Pengiriman tetap dapat dibuat tanpa tautan.'
                          : 'Permintaan yang ditautkan akan membatasi jumlah kirim sesuai sisa permintaan.'
                    }
                  />
                </View>

                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionTitle}>Alokasi Barang Kirim</Text>
                  <Text style={styles.sectionCount}>{items.length} Item</Text>
                </View>

                <View style={styles.itemsList}>
                  {items.map((item, index) => {
                    const barang =
                      item.barangId === null
                        ? null
                        : barangMap.get(item.barangId) ?? null;
                    const sisa =
                      linkedPermintaan && barang
                        ? computeSisaPermintaan(
                            linkedPermintaan,
                            barang.id,
                            pengirimanList
                          )
                        : null;
                    const helper = barang
                      ? `Tersedia di gudang: ${formatQuantity(barang.stok_gudang)} ${barang.satuan_dasar}${
                          sisa !== null
                            ? ` · Sisa permintaan: ${formatQuantity(sisa)} ${barang.satuan_dasar}`
                            : ''
                        }.`
                      : 'Pilih barang untuk melihat stok dan satuan dasar.';

                    return (
                      <View key={item.key} style={styles.itemCard}>
                        <View style={styles.itemHeader}>
                          <Text style={styles.itemTitle}>
                            Barang {index + 1}
                          </Text>
                          {items.length > 1 ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={`Hapus barang ${index + 1}`}
                              disabled={saving}
                              onPress={() => removeItem(item.key)}
                              style={({ pressed }) => [
                                styles.removeButton,
                                pressed && styles.pressed,
                              ]}>
                              <Ionicons
                                name="trash-outline"
                                size={18}
                                color={Colors.danger}
                              />
                              <Text style={styles.removeText}>Hapus</Text>
                            </Pressable>
                          ) : null}
                        </View>

                        <SelectField
                          label="Nama Barang"
                          placeholder="Pilih barang"
                          value={item.barangId}
                          options={barangOptions}
                          onSelect={(value) =>
                            updateItem(item.key, {
                              barangId: Number(value),
                            })
                          }
                          searchable
                          modalTitle={`Pilih Barang #${index + 1}`}
                          searchPlaceholder="Cari nama barang..."
                          emptyMessage={
                            linkedPermintaan
                              ? 'Tidak ada sisa barang pada permintaan yang ditautkan.'
                              : 'Belum ada barang aktif.'
                          }
                          disabled={saving}
                        />

                        <FormInput
                          label={`Jumlah Kirim (${barang?.satuan_dasar ?? 'satuan dasar'})`}
                          value={item.qty}
                          onChangeText={(value) =>
                            updateItem(item.key, { qty: value })
                          }
                          placeholder="0"
                          keyboardType="decimal-pad"
                          editable={!saving}
                          helper={helper}
                        />

                        {barang ? (
                          <KemasanHelper
                            key={`${item.key}-${barang.id}`}
                            namaKemasan={barang.nama_kemasan}
                            isiPerKemasan={barang.isi_per_kemasan}
                            satuanDasar={barang.satuan_dasar}
                            disabled={saving}
                            onApply={(qty) =>
                              updateItem(item.key, { qty })
                            }
                          />
                        ) : null}
                      </View>
                    );
                  })}
                </View>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Tambah Barang"
                  disabled={saving || !canAddItem}
                  onPress={addItem}
                  style={({ pressed }) => [
                    styles.addButton,
                    pressed && styles.pressed,
                    (saving || !canAddItem) && styles.disabled,
                  ]}>
                  <Ionicons
                    name="add-circle-outline"
                    size={20}
                    color={Colors.primary}
                  />
                  <Text style={styles.addButtonText}>Tambah Barang</Text>
                </Pressable>

                {formError ? (
                  <View style={styles.errorBox} accessibilityLiveRegion="polite">
                    <Ionicons
                      name="alert-circle-outline"
                      size={18}
                      color={Colors.onDangerContainer}
                    />
                    <Text style={styles.errorText}>{formError}</Text>
                  </View>
                ) : null}

                {idConflict ? (
                  <View style={styles.conflictCard}>
                    <Text style={styles.conflictText}>
                      ID transaksi ini sudah tercatat di server dengan isi yang
                      berbeda. Buat ID transaksi baru untuk mengirim ulang isi
                      form saat ini.
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Buat Transaksi Baru"
                      disabled={saving}
                      onPress={handleResetTransactionId}
                      style={({ pressed }) => [
                        styles.resetButton,
                        pressed && styles.pressed,
                        saving && styles.disabled,
                      ]}>
                      <Ionicons
                        name="refresh-outline"
                        size={18}
                        color={Colors.primary}
                      />
                      <Text style={styles.resetButtonText}>
                        Buat Transaksi Baru
                      </Text>
                    </Pressable>
                  </View>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Buat Pengiriman"
                  disabled={saving}
                  onPress={() => void handleSubmit()}
                  style={({ pressed }) => [
                    styles.submitButton,
                    pressed && styles.pressed,
                    saving && styles.disabled,
                  ]}>
                  {saving ? (
                    <ActivityIndicator size="small" color={Colors.onPrimary} />
                  ) : (
                    <>
                      <Ionicons
                        name="car-outline"
                        size={20}
                        color={Colors.onPrimary}
                      />
                      <Text style={styles.submitText}>Buat Pengiriman</Text>
                    </>
                  )}
                </Pressable>
              </>
            )}
          </>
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
  formCard: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  poskoSummary: {
    gap: Spacing.xs,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  poskoSummaryHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  poskoSummaryTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
    color: Colors.text,
  },
  poskoSummaryMeta: {
    fontSize: 12,
    lineHeight: 17,
    color: Colors.textSecondary,
  },
  overrideBox: {
    gap: Spacing.md,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.warningContainer,
  },
  overrideHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  overrideTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    color: Colors.onWarningContainer,
  },
  overrideHint: {
    fontSize: 12,
    lineHeight: 17,
    color: Colors.onWarningContainer,
  },
  presetList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  presetChip: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
  },
  presetChipSelected: {
    backgroundColor: Colors.primaryContainer,
    borderColor: Colors.primary,
  },
  presetChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.primary,
  },
  presetChipTextSelected: {
    color: Colors.onPrimaryContainer,
  },
  sectionHeader: {
    marginTop: Spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: Colors.text,
  },
  sectionCount: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  itemsList: {
    gap: Spacing.md,
  },
  itemCard: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  itemHeader: {
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  itemTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.text,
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
    fontWeight: '600',
    color: Colors.danger,
  },
  addButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: Colors.primary,
    backgroundColor: Colors.surface,
  },
  addButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.primary,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: Colors.dangerContainer,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onDangerContainer,
  },
  conflictCard: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  conflictText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  resetButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.primaryContainer,
  },
  resetButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.primary,
  },
  submitButton: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  submitText: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.onPrimary,
  },
  pressed: {
    opacity: 0.85,
  },
  disabled: {
    opacity: 0.6,
  },
});
