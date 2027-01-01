import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { BarChart } from "react-native-gifted-charts";
import { SafeAreaView } from "react-native-safe-area-context";

import { api } from "@/api/client";
import { getApiErrorMessage } from "@/api/errors";
import { BrandHeader } from "@/components/BrandHeader";
import { RingkasanSituasiAiCard } from "@/components/screens/admin/RingkasanSituasiAiCard";
import { Badge } from "@/components/ui/Badge";
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from "@/components/ui/StateViews";
import { Colors, MonoFont, Radius, Spacing } from "@/constants/theme";
import { useAuth } from "@/context/AuthContext";
import type { SummarizeNotesResponse } from "@/types/ai";
import type {
  DistribusiResponse,
  EvaluasiDssResponse,
  PemenuhanPoskoItem,
  StokRealtimeResponse,
} from "@/types/laporan";
import { formatQuantity } from "@/utils/format";
import {
  formatDateRangeLabel,
  formatShortLabel,
  getPemenuhanColor,
  getPeriodDateRange,
  LAPORAN_PERIOD_OPTIONS,
  type LaporanPeriodKey,
} from "@/utils/laporan";
import { exportLaporanDistribusiPdf } from "@/utils/pdf";
import { getHeaderSubtitle } from "@/utils/user";

export function LaporanAdminScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const { width: windowWidth } = useWindowDimensions();

  const [period, setPeriod] = useState<LaporanPeriodKey>("7d");
  const [periodModalVisible, setPeriodModalVisible] = useState(false);

  const [pemenuhan, setPemenuhan] = useState<PemenuhanPoskoItem[]>([]);
  const [stok, setStok] = useState<StokRealtimeResponse | null>(null);
  const [distribusi, setDistribusi] = useState<DistribusiResponse | null>(null);
  const [evaluasi, setEvaluasi] = useState<EvaluasiDssResponse | null>(null);
  const [aiSummary, setAiSummary] = useState<SummarizeNotesResponse | null>(
    null,
  );

  const [expandedPoskoId, setExpandedPoskoId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const hasLoadedRef = useRef(false);
  const requestSeqRef = useRef(0);

  const dateRange = useMemo(() => getPeriodDateRange(period), [period]);
  const selectedPeriodOption =
    LAPORAN_PERIOD_OPTIONS.find((item) => item.key === period) ??
    LAPORAN_PERIOD_OPTIONS[1];
  const periodLabel = formatDateRangeLabel(
    dateRange.startDate,
    dateRange.endDate,
  );
  const activeAiSummary =
    aiSummary &&
    aiSummary.start_date === dateRange.startDate &&
    aiSummary.end_date === dateRange.endDate
      ? aiSummary
      : null;

  const loadData = useCallback(
    async (showLoader: boolean) => {
      const requestId = requestSeqRef.current + 1;
      requestSeqRef.current = requestId;
      if (showLoader) setLoading(true);
      try {
        const rangeParams = {
          start_date: dateRange.startDate,
          end_date: dateRange.endDate,
        };
        const [pemenuhanRes, stokRes, distribusiRes, evaluasiRes] =
          await Promise.all([
            api.get<PemenuhanPoskoItem[]>("/laporan/pemenuhan-posko"),
            api.get<StokRealtimeResponse>("/laporan/stok-realtime"),
            api.get<DistribusiResponse>("/laporan/distribusi", {
              params: rangeParams,
            }),
            api.get<EvaluasiDssResponse>("/laporan/evaluasi-dss", {
              params: rangeParams,
            }),
          ]);
        if (requestSeqRef.current !== requestId) return;
        setPemenuhan(pemenuhanRes.data);
        setStok(stokRes.data);
        setDistribusi(distribusiRes.data);
        setEvaluasi(evaluasiRes.data);
        setError(null);
        hasLoadedRef.current = true;
        setLoadedOnce(true);
      } catch (err) {
        if (requestSeqRef.current !== requestId) return;
        setError(getApiErrorMessage(err, "Gagal memuat data laporan."));
      } finally {
        if (requestSeqRef.current === requestId) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [dateRange.startDate, dateRange.endDate],
  );

  useFocusEffect(
    useCallback(() => {
      void loadData(!hasLoadedRef.current);
      return () => {
        requestSeqRef.current += 1;
      };
    }, [loadData]),
  );

  const handleRefresh = () => {
    setRefreshing(true);
    void loadData(false);
  };

  const handleExportPdf = async () => {
    if (exportingPdf) return;
    if (!distribusi && !stok && pemenuhan.length === 0) {
      Alert.alert(
        "Belum Ada Data",
        "Tunggu data laporan selesai dimuat sebelum mengekspor PDF.",
      );
      return;
    }
    setExportingPdf(true);
    try {
      await exportLaporanDistribusiPdf({
        startDate: dateRange.startDate,
        endDate: dateRange.endDate,
        distribusi,
        pemenuhan,
        stok,
        evaluasi,
        aiSummary: activeAiSummary,
      });
    } catch (err) {
      Alert.alert(
        "Gagal Mengekspor PDF",
        getApiErrorMessage(err, "Tidak dapat membuat laporan PDF saat ini."),
      );
    } finally {
      setExportingPdf(false);
    }
  };

  const pemenuhanChartData = useMemo(() => {
    return pemenuhan.map((item) => {
      const pct = Math.max(
        0,
        Math.min(100, Math.round(item.rasio_pemenuhan_persen)),
      );
      return {
        value: pct,
        label: formatShortLabel(item.nama_posko, 10),
        frontColor: getPemenuhanColor(item.rasio_pemenuhan_persen),
        topLabelComponent: () => <Text style={styles.barTopLabel}>{pct}%</Text>,
      };
    });
  }, [pemenuhan]);

  // Show up to 6 key items prioritized by low-stock alert first for readability.
  const stokChartItems = useMemo(() => {
    const items = [...(stok?.items ?? [])];
    items.sort((a, b) => {
      if (a.is_stok_menipis !== b.is_stok_menipis) {
        return a.is_stok_menipis ? -1 : 1;
      }
      return (
        b.stok_gudang +
        b.stok_dalam_perjalanan -
        (a.stok_gudang + a.stok_dalam_perjalanan)
      );
    });
    return items.slice(0, 6);
  }, [stok]);

  const stokChartData = useMemo(() => {
    const bars: {
      value: number;
      label?: string;
      frontColor: string;
      spacing?: number;
      labelWidth?: number;
    }[] = [];
    for (const item of stokChartItems) {
      bars.push({
        value: Math.max(0, Number(item.stok_gudang) || 0),
        label: formatShortLabel(item.nama_barang, 9),
        frontColor: item.is_stok_menipis
          ? Colors.statusMendesak
          : Colors.primary,
        spacing: 4,
        labelWidth: 58,
      });
      bars.push({
        value: Math.max(0, Number(item.stok_dalam_perjalanan) || 0),
        frontColor: Colors.statusSiaga,
        spacing: 18,
      });
    }
    return bars;
  }, [stokChartItems]);

  const stokMaxVal = useMemo(() => {
    const highest = stokChartItems.reduce(
      (max, item) =>
        Math.max(max, item.stok_gudang, item.stok_dalam_perjalanan, 10),
      10,
    );
    return Math.ceil((highest * 1.2) / 10) * 10;
  }, [stokChartItems]);

  const chartWidth = Math.max(220, windowWidth - 110);
  const ringkasan = distribusi?.ringkasan;

  return (
    <View style={styles.screen}>
      <BrandHeader subtitle={getHeaderSubtitle(user)} />
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            colors={[Colors.primary]}
            tintColor={Colors.primary}
          />
        }
      >
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Laporan & Analitik</Text>
          <Text style={styles.subtitle}>
            Rasio pemenuhan kebutuhan posko, saldo stok, dan ringkasan situasi
            lapangan.
          </Text>
        </View>

        <View style={styles.controlsRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Pilih periode laporan"
            onPress={() => setPeriodModalVisible(true)}
            style={({ pressed }) => [
              styles.periodButton,
              pressed && styles.pressed,
            ]}
          >
            <Ionicons
              name="calendar-outline"
              size={18}
              color={Colors.primary}
            />
            <Text style={styles.periodButtonText} numberOfLines={1}>
              {periodLabel}
            </Text>
            <Ionicons
              name="chevron-down"
              size={18}
              color={Colors.textSecondary}
            />
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Ekspor PDF Laporan Distribusi"
            disabled={exportingPdf || loading}
            onPress={() => void handleExportPdf()}
            style={({ pressed }) => [
              styles.exportButton,
              pressed && styles.pressed,
              (exportingPdf || loading) && styles.disabled,
            ]}
          >
            {exportingPdf ? (
              <ActivityIndicator size="small" color={Colors.onPrimary} />
            ) : (
              <Ionicons
                name="document-text-outline"
                size={18}
                color={Colors.onPrimary}
              />
            )}
            <Text style={styles.exportButtonText}>
              {exportingPdf ? "Memproses..." : "Ekspor PDF"}
            </Text>
          </Pressable>
        </View>

        {loading && !loadedOnce ? (
          <LoadingState message="Memuat laporan dan grafik..." />
        ) : null}

        {error ? (
          <ErrorState message={error} onRetry={() => void loadData(true)} />
        ) : null}

        {ringkasan ? (
          <>
            <View style={styles.kpiGrid}>
              <View style={styles.kpiCard}>
                <Text style={styles.kpiVal}>{ringkasan.total_pengiriman}</Text>
                <Text style={styles.kpiLabel}>Total Kirim</Text>
              </View>
              <View style={styles.kpiCard}>
                <Text style={[styles.kpiVal, { color: Colors.statusSiaga }]}>
                  {ringkasan.dalam_perjalanan}
                </Text>
                <Text style={styles.kpiLabel}>Berjalan</Text>
              </View>
              <View style={styles.kpiCard}>
                <Text style={[styles.kpiVal, { color: Colors.statusAman }]}>
                  {ringkasan.terkirim_utuh}
                </Text>
                <Text style={styles.kpiLabel}>Utuh</Text>
              </View>
              <View style={styles.kpiCard}>
                <Text style={[styles.kpiVal, { color: Colors.statusMendesak }]}>
                  {ringkasan.gagal_retur}
                </Text>
                <Text style={styles.kpiLabel}>Retur</Text>
              </View>
            </View>
            {ringkasan.terkirim_sebagian > 0 ? (
              <View style={styles.kpiNote}>
                <Ionicons
                  name="information-circle-outline"
                  size={14}
                  color={Colors.onWarningContainer}
                />
                <Text style={styles.kpiNoteText}>
                  {ringkasan.terkirim_sebagian} kiriman terkirim sebagian
                  (terpisah dari kartu Utuh/Retur).
                </Text>
              </View>
            ) : null}
          </>
        ) : null}

        {/* Card 1: Rasio Pemenuhan Posko */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>Rasio Pemenuhan Posko (%)</Text>
            <Text style={styles.cardSubtitle}>
              Rata-rata pemenuhan per barang (maks. 100% per jenis kebutuhan).
            </Text>
          </View>

          {pemenuhan.length === 0 && !loading ? (
            <EmptyState
              icon="bar-chart-outline"
              title="Belum Ada Data Pemenuhan"
              message="Belum ada posko aktif atau permintaan terlayani untuk dihitung."
            />
          ) : pemenuhan.length > 0 ? (
            <>
              <View style={styles.progressList}>
                {pemenuhan.map((item) => {
                  const pct = Math.max(
                    0,
                    Math.min(100, Math.round(item.rasio_pemenuhan_persen)),
                  );
                  const barColor = getPemenuhanColor(
                    item.rasio_pemenuhan_persen,
                  );
                  const isExpanded = expandedPoskoId === item.posko_id;

                  return (
                    <View key={item.posko_id} style={styles.progressBlock}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Rincian pemenuhan ${item.nama_posko}`}
                        onPress={() =>
                          setExpandedPoskoId(isExpanded ? null : item.posko_id)
                        }
                        style={({ pressed }) => [
                          styles.progressHeader,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={styles.progressName} numberOfLines={1}>
                          {item.nama_posko}
                        </Text>
                        <Text style={[styles.progressPct, { color: barColor }]}>
                          {pct}%
                        </Text>
                      </Pressable>
                      <View style={styles.progressTrack}>
                        <View
                          style={[
                            styles.progressFill,
                            { width: `${pct}%`, backgroundColor: barColor },
                          ]}
                        />
                      </View>
                      <Text style={styles.progressMeta}>
                        {item.jumlah_permintaan} Permintaan · Ketuk untuk
                        rincian barang
                      </Text>

                      {isExpanded && item.rincian_barang.length > 0 ? (
                        <View style={styles.detailList}>
                          {item.rincian_barang.map((barang) => (
                            <View
                              key={barang.barang_id}
                              style={styles.detailRow}
                            >
                              <Text style={styles.detailName}>
                                {barang.nama_barang}
                              </Text>
                              <Text style={styles.detailValue}>
                                {formatQuantity(barang.total_qty_diterima)} /{" "}
                                {formatQuantity(barang.total_qty_minta)}{" "}
                                {barang.satuan_dasar} (
                                {Math.round(barang.rasio_persen)}%)
                              </Text>
                            </View>
                          ))}
                        </View>
                      ) : isExpanded ? (
                        <Text style={styles.emptyDetailText}>
                          Belum ada permintaan disetujui pada posko ini.
                        </Text>
                      ) : null}
                    </View>
                  );
                })}
              </View>

              <View style={styles.chartWrap}>
                <Text style={styles.chartCaption}>
                  Grafik Perbandingan Pemenuhan Posko
                </Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.chartScroll}
                >
                  <BarChart
                    data={pemenuhanChartData}
                    width={Math.max(chartWidth, pemenuhanChartData.length * 64)}
                    height={160}
                    barWidth={34}
                    spacing={22}
                    initialSpacing={14}
                    maxValue={100}
                    noOfSections={4}
                    roundedTop
                    yAxisThickness={0}
                    xAxisThickness={1}
                    xAxisColor={Colors.outlineVariant}
                    rulesColor={Colors.surfaceContainer}
                    yAxisTextStyle={styles.axisText}
                    xAxisLabelTextStyle={styles.xAxisText}
                    isAnimated
                    animationDuration={250}
                  />
                </ScrollView>
              </View>
            </>
          ) : null}
        </View>

        {/* Card 2: Saldo Stok Gudang */}
        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <View style={styles.cardHeaderFlex}>
              <Text style={styles.cardTitle}>Saldo Stok Gudang</Text>
              <Text style={styles.cardSubtitle}>
                Perbandingan stok gudang dan stok dalam perjalanan (6 item
                prioritas).
              </Text>
            </View>
            {stok ? (
              <Badge
                label={
                  stok.ringkasan.jumlah_item_menipis > 0
                    ? `${stok.ringkasan.jumlah_item_menipis} Menipis`
                    : "Stok Aman"
                }
                tone={
                  stok.ringkasan.jumlah_item_menipis > 0 ? "danger" : "success"
                }
              />
            ) : null}
          </View>

          <View style={styles.legendRow}>
            <View style={styles.legendItem}>
              <View
                style={[styles.legendDot, { backgroundColor: Colors.primary }]}
              />
              <Text style={styles.legendText}>Gudang</Text>
            </View>
            <View style={styles.legendItem}>
              <View
                style={[
                  styles.legendDot,
                  { backgroundColor: Colors.statusMendesak },
                ]}
              />
              <Text style={styles.legendText}>Menipis</Text>
            </View>
            <View style={styles.legendItem}>
              <View
                style={[
                  styles.legendDot,
                  { backgroundColor: Colors.statusSiaga },
                ]}
              />
              <Text style={styles.legendText}>In-Transit</Text>
            </View>
          </View>

          {stokChartItems.length === 0 && !loading ? (
            <EmptyState
              icon="cube-outline"
              title="Belum Ada Data Stok"
              message="Tambahkan barang logistik aktif untuk melihat grafik saldo stok."
            />
          ) : stokChartItems.length > 0 ? (
            <>
              <View style={styles.chartWrap}>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.chartScroll}
                >
                  <BarChart
                    data={stokChartData}
                    width={Math.max(chartWidth, stokChartItems.length * 72)}
                    height={165}
                    barWidth={18}
                    initialSpacing={14}
                    maxValue={stokMaxVal}
                    noOfSections={4}
                    roundedTop
                    yAxisThickness={0}
                    xAxisThickness={1}
                    xAxisColor={Colors.outlineVariant}
                    rulesColor={Colors.surfaceContainer}
                    yAxisTextStyle={styles.axisText}
                    xAxisLabelTextStyle={styles.xAxisText}
                    isAnimated
                    animationDuration={250}
                  />
                </ScrollView>
              </View>
              <Text style={styles.unitDisclaimer}>
                Catatan: Setiap barang memakai satuan dasarnya sendiri (kg,
                liter, unit) dan tidak dijumlahkan lintas satuan.
              </Text>
              <View style={styles.stokList}>
                {stokChartItems.map((item) => (
                  <View key={item.barang_id} style={styles.stokRow}>
                    <View style={styles.stokRowLeft}>
                      <Text style={styles.stokName} numberOfLines={1}>
                        {item.nama_barang}
                      </Text>
                      <Text style={styles.stokSub}>
                        Min. Alert: {formatQuantity(item.min_stok_alert)}{" "}
                        {item.satuan_dasar}
                      </Text>
                    </View>
                    <View style={styles.stokRowRight}>
                      <Text
                        style={[
                          styles.stokValue,
                          item.is_stok_menipis && styles.stokValueDanger,
                        ]}
                      >
                        {formatQuantity(item.stok_gudang)} {item.satuan_dasar}
                      </Text>
                      <Text style={styles.stokTransit}>
                        Transit: {formatQuantity(item.stok_dalam_perjalanan)}{" "}
                        {item.satuan_dasar}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            </>
          ) : null}
        </View>

        {/* Card 3: Ringkasan Situasi AI (on-demand only) */}
        <RingkasanSituasiAiCard
          startDate={dateRange.startDate}
          endDate={dateRange.endDate}
          onSummaryChange={setAiSummary}
        />

        {/* Card 4: Tautan Laporan Lanjutan */}
        <View style={styles.navSection}>
          <Text style={styles.navSectionTitle}>Laporan Lanjutan</Text>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Buka Riwayat Mutasi Stok"
            onPress={() =>
              router.push(
                `/mutasi-stok?start_date=${dateRange.startDate}&end_date=${dateRange.endDate}` as Href,
              )
            }
            style={({ pressed }) => [styles.navCard, pressed && styles.pressed]}
          >
            <View style={styles.navIconBox}>
              <Ionicons
                name="swap-horizontal-outline"
                size={22}
                color={Colors.primary}
              />
            </View>
            <View style={styles.navTextBlock}>
              <Text style={styles.navTitle}>Riwayat Mutasi Stok</Text>
              <Text style={styles.navSubtitle}>
                Audit keluar-masuk donasi, pengiriman, retur, selisih, dan
                penyesuaian.
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={20} color={Colors.outline} />
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Buka Evaluasi DSS"
            onPress={() =>
              router.push(
                `/evaluasi-dss?start_date=${dateRange.startDate}&end_date=${dateRange.endDate}` as Href,
              )
            }
            style={({ pressed }) => [styles.navCard, pressed && styles.pressed]}
          >
            <View style={styles.navIconBox}>
              <Ionicons
                name="analytics-outline"
                size={22}
                color={Colors.primary}
              />
            </View>
            <View style={styles.navTextBlock}>
              <View style={styles.navTitleRow}>
                <Text style={styles.navTitle}>Evaluasi DSS</Text>
                {evaluasi && evaluasi.total_keputusan > 0 ? (
                  <Badge
                    label={`${Math.round(evaluasi.persentase_diikuti)}% Sesuai Prioritas`}
                    tone="primary"
                  />
                ) : null}
              </View>
              <Text style={styles.navSubtitle}>
                Perbandingan saran prioritas SAW yang sesuai prioritas vs
                dialihkan admin.
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={20} color={Colors.outline} />
          </Pressable>
        </View>
      </ScrollView>

      {/* Period Picker Modal */}
      <Modal
        visible={periodModalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setPeriodModalVisible(false)}
      >
        <Pressable
          style={styles.modalBackdrop}
          onPress={() => setPeriodModalVisible(false)}
        >
          <SafeAreaView edges={["bottom"]} style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Pilih Periode Laporan</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Tutup pilihan periode"
                onPress={() => setPeriodModalVisible(false)}
                style={styles.modalCloseBtn}
              >
                <Ionicons name="close" size={22} color={Colors.text} />
              </Pressable>
            </View>
            {LAPORAN_PERIOD_OPTIONS.map((option) => {
              const range = getPeriodDateRange(option.key);
              const selected = option.key === period;
              return (
                <Pressable
                  key={option.key}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => {
                    setPeriod(option.key);
                    setPeriodModalVisible(false);
                  }}
                  style={({ pressed }) => [
                    styles.modalOption,
                    selected && styles.modalOptionSelected,
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={styles.modalOptionText}>
                    <Text style={styles.modalOptionTitle}>{option.label}</Text>
                    <Text style={styles.modalOptionSub}>
                      {formatDateRangeLabel(range.startDate, range.endDate)}{" "}
                      (WIB)
                    </Text>
                  </View>
                  {selected ? (
                    <Ionicons
                      name="checkmark-circle"
                      size={22}
                      color={Colors.primary}
                    />
                  ) : null}
                </Pressable>
              );
            })}
            <Text style={styles.modalHint}>
              Periode aktif: {selectedPeriodOption.label} ({periodLabel})
            </Text>
          </SafeAreaView>
        </Pressable>
      </Modal>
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
    fontWeight: "700",
    color: Colors.text,
    letterSpacing: -0.25,
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.textSecondary,
  },
  controlsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.sm,
  },
  periodButton: {
    flex: 1,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  periodButtonText: {
    flex: 1,
    fontSize: 13,
    fontWeight: "600",
    color: Colors.text,
    fontVariant: ["tabular-nums"],
  },
  exportButton: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.primary,
  },
  exportButtonText: {
    fontSize: 13,
    fontWeight: "700",
    color: Colors.onPrimary,
  },
  kpiGrid: {
    flexDirection: "row",
    gap: Spacing.sm,
  },
  kpiCard: {
    flex: 1,
    alignItems: "center",
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.xs,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
    gap: 2,
  },
  kpiVal: {
    fontSize: 20,
    fontWeight: "700",
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ["tabular-nums"],
  },
  kpiLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: Colors.textSecondary,
  },
  kpiNote: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.lg,
    backgroundColor: Colors.warningContainer,
  },
  kpiNoteText: {
    flex: 1,
    fontSize: 11,
    lineHeight: 16,
    fontWeight: "600",
    color: Colors.onWarningContainer,
  },
  card: {
    gap: Spacing.md,
    padding: Spacing.lg,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  cardHeader: {
    gap: 2,
  },
  cardHeaderRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: Spacing.sm,
  },
  cardHeaderFlex: {
    flex: 1,
    gap: 2,
  },
  cardTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: Colors.text,
  },
  cardSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  progressList: {
    gap: Spacing.md,
  },
  progressBlock: {
    gap: 4,
  },
  progressHeader: {
    minHeight: 24,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: Spacing.sm,
  },
  progressName: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
    color: Colors.text,
  },
  progressPct: {
    fontSize: 14,
    fontWeight: "700",
    fontFamily: MonoFont,
    fontVariant: ["tabular-nums"],
  },
  progressTrack: {
    height: 10,
    borderRadius: Radius.full,
    backgroundColor: Colors.surfaceContainer,
    overflow: "hidden",
  },
  progressFill: {
    height: 10,
    borderRadius: Radius.full,
  },
  progressMeta: {
    fontSize: 11,
    color: Colors.textSecondary,
  },
  detailList: {
    gap: Spacing.xs,
    marginTop: Spacing.xs,
    padding: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: Colors.surfaceLow,
  },
  detailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: Spacing.sm,
  },
  detailName: {
    flex: 1,
    fontSize: 12,
    fontWeight: "600",
    color: Colors.text,
  },
  detailValue: {
    fontSize: 12,
    color: Colors.textSecondary,
    fontVariant: ["tabular-nums"],
  },
  emptyDetailText: {
    fontSize: 12,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  chartWrap: {
    gap: Spacing.xs,
    paddingTop: Spacing.sm,
    borderTopWidth: 1,
    borderTopColor: Colors.surfaceContainer,
  },
  chartCaption: {
    fontSize: 12,
    fontWeight: "600",
    color: Colors.textSecondary,
  },
  chartScroll: {
    paddingRight: Spacing.md,
    paddingTop: Spacing.sm,
  },
  barTopLabel: {
    fontSize: 10,
    fontWeight: "700",
    color: Colors.text,
    marginBottom: 2,
    fontVariant: ["tabular-nums"],
  },
  axisText: {
    fontSize: 10,
    color: Colors.textSecondary,
  },
  xAxisText: {
    fontSize: 10,
    color: Colors.textSecondary,
    textAlign: "center",
  },
  legendRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: Spacing.md,
  },
  legendItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  legendDot: {
    width: 10,
    height: 10,
    borderRadius: Radius.full,
  },
  legendText: {
    fontSize: 12,
    fontWeight: "600",
    color: Colors.textSecondary,
  },
  unitDisclaimer: {
    fontSize: 11,
    lineHeight: 16,
    color: Colors.textSecondary,
  },
  stokList: {
    gap: Spacing.sm,
  },
  stokRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: Spacing.sm,
    paddingTop: Spacing.sm,
    borderTopWidth: 1,
    borderTopColor: Colors.surfaceContainer,
  },
  stokRowLeft: {
    flex: 1,
    gap: 2,
  },
  stokName: {
    fontSize: 13,
    fontWeight: "600",
    color: Colors.text,
  },
  stokSub: {
    fontSize: 11,
    color: Colors.textSecondary,
    fontVariant: ["tabular-nums"],
  },
  stokRowRight: {
    alignItems: "flex-end",
    gap: 2,
  },
  stokValue: {
    fontSize: 13,
    fontWeight: "700",
    color: Colors.primary,
    fontFamily: MonoFont,
    fontVariant: ["tabular-nums"],
  },
  stokValueDanger: {
    color: Colors.statusMendesak,
  },
  stokTransit: {
    fontSize: 11,
    color: Colors.textSecondary,
    fontVariant: ["tabular-nums"],
  },
  navSection: {
    gap: Spacing.sm,
  },
  navSectionTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: Colors.text,
  },
  navCard: {
    minHeight: 72,
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.md,
    padding: Spacing.md,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  navIconBox: {
    width: 44,
    height: 44,
    borderRadius: Radius.lg,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.primaryContainer,
  },
  navTextBlock: {
    flex: 1,
    gap: 2,
  },
  navTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.sm,
    flexWrap: "wrap",
  },
  navTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: Colors.text,
  },
  navSubtitle: {
    fontSize: 12,
    lineHeight: 17,
    color: Colors.textSecondary,
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(15, 23, 42, 0.4)",
  },
  modalSheet: {
    backgroundColor: Colors.surface,
    borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl,
    padding: Spacing.lg,
    gap: Spacing.sm,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: Spacing.xs,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: Colors.text,
  },
  modalCloseBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  modalOption: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.md,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  modalOptionSelected: {
    borderColor: Colors.primary,
    backgroundColor: Colors.primaryContainer,
  },
  modalOptionText: {
    flex: 1,
    gap: 2,
  },
  modalOptionTitle: {
    fontSize: 15,
    fontWeight: "600",
    color: Colors.text,
  },
  modalOptionSub: {
    fontSize: 12,
    color: Colors.textSecondary,
    fontVariant: ["tabular-nums"],
  },
  modalHint: {
    marginTop: Spacing.xs,
    fontSize: 12,
    color: Colors.textSecondary,
    textAlign: "center",
  },
  pressed: {
    opacity: 0.85,
  },
  disabled: {
    opacity: 0.6,
  },
});
