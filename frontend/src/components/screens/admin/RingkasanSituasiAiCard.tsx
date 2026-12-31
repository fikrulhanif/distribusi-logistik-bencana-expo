import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { alertAiFallback, requestSummarizeNotes } from "@/api/ai";
import { Colors, Radius, Spacing } from "@/constants/theme";
import type { SummarizeNotesResponse } from "@/types/ai";
import {
  LAPORAN_PERIOD_OPTIONS,
  getPeriodDateRange,
  type LaporanPeriodKey,
} from "@/utils/laporan";

interface RingkasanSituasiAiCardProps {
  startDate?: string;
  endDate?: string;
  onSummaryChange?: (summary: SummarizeNotesResponse | null) => void;
}

function buildWhatsAppText(summary: SummarizeNotesResponse): string {
  const lines: string[] = [
    `*Ringkasan Situasi LogiSiaga*`,
    `Periode: ${summary.start_date} s.d. ${summary.end_date} (WIB)`,
    "",
    summary.ringkasan_situasi,
  ];
  if (summary.prioritas_utama.length > 0) {
    lines.push("", "*Prioritas Utama:*");
    for (const item of summary.prioritas_utama) {
      lines.push(`• ${item}`);
    }
  }
  if (summary.rekomendasi_aksi.length > 0) {
    lines.push("", "*Rekomendasi Aksi:*");
    for (const item of summary.rekomendasi_aksi) {
      lines.push(`• ${item}`);
    }
  }
  return lines.join("\n");
}

export function RingkasanSituasiAiCard({
  startDate: controlledStartDate,
  endDate: controlledEndDate,
  onSummaryChange,
}: RingkasanSituasiAiCardProps = {}) {
  const isControlled = Boolean(controlledStartDate && controlledEndDate);
  const [period, setPeriod] = useState<LaporanPeriodKey>("7d");
  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<SummarizeNotesResponse | null>(null);
  const [copied, setCopied] = useState(false);

  const range = isControlled
    ? { startDate: controlledStartDate!, endDate: controlledEndDate! }
    : getPeriodDateRange(period);

  const activeSummary =
    summary &&
    summary.start_date === range.startDate &&
    summary.end_date === range.endDate
      ? summary
      : null;
  const isCopied = copied && activeSummary !== null;

  const handleGenerate = async () => {
    if (loading) return;
    setLoading(true);
    setCopied(false);
    try {
      const result = await requestSummarizeNotes(
        range.startDate,
        range.endDate,
      );
      setSummary(result);
      onSummaryChange?.(result);
    } catch (err) {
      alertAiFallback("Ringkasan AI Tidak Tersedia", err);
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = async () => {
    if (!activeSummary) return;
    await Clipboard.setStringAsync(buildWhatsAppText(activeSummary));
    setCopied(true);
    Alert.alert("Tersalin", "Ringkasan situasi siap ditempel ke WhatsApp.");
  };

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.titleRow}>
          <Ionicons name="sparkles-outline" size={20} color={Colors.primary} />
          <Text style={styles.title}>Ringkasan Situasi AI</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Buat Ringkasan AI"
          disabled={loading}
          onPress={() => void handleGenerate()}
          style={({ pressed }) => [
            styles.generateButton,
            pressed && styles.pressed,
            loading && styles.disabled,
          ]}
        >
          {loading ? (
            <ActivityIndicator size="small" color={Colors.primary} />
          ) : (
            <Ionicons name="refresh-outline" size={16} color={Colors.primary} />
          )}
          <Text style={styles.generateButtonText}>
            {loading ? "Memproses..." : "Buat Ringkasan AI"}
          </Text>
        </Pressable>
      </View>

      {!isControlled ? (
        <View style={styles.chipRow}>
          {LAPORAN_PERIOD_OPTIONS.map((option) => {
            const selected = option.key === period;
            return (
              <Pressable
                key={option.key}
                accessibilityRole="button"
                accessibilityLabel={`Periode ${option.label}`}
                accessibilityState={{ selected }}
                disabled={loading}
                onPress={() => setPeriod(option.key)}
                style={({ pressed }) => [
                  styles.periodChip,
                  selected && styles.periodChipSelected,
                  pressed && styles.pressed,
                ]}
              >
                <Text
                  style={[
                    styles.periodChipText,
                    selected && styles.periodChipTextSelected,
                  ]}
                >
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {activeSummary ? (
        <>
          <View style={styles.summaryBox}>
            <Text style={styles.metaText}>
              Periode {activeSummary.start_date} s.d. {activeSummary.end_date}{" "}
              (WIB)
            </Text>
            <Text style={styles.bodyText}>
              {activeSummary.ringkasan_situasi}
            </Text>

            {activeSummary.prioritas_utama.length > 0 ? (
              <View style={styles.listSection}>
                <Text style={styles.sectionTitle}>Prioritas Utama</Text>
                {activeSummary.prioritas_utama.map((item, index) => (
                  <View key={`p-${index}`} style={styles.bulletRow}>
                    <Text style={styles.bulletDot}>•</Text>
                    <Text style={styles.bulletText}>{item}</Text>
                  </View>
                ))}
              </View>
            ) : null}

            {activeSummary.rekomendasi_aksi.length > 0 ? (
              <View style={styles.listSection}>
                <Text style={styles.sectionTitle}>Rekomendasi Aksi</Text>
                {activeSummary.rekomendasi_aksi.map((item, index) => (
                  <View key={`r-${index}`} style={styles.bulletRow}>
                    <Text style={styles.bulletDot}>•</Text>
                    <Text style={styles.bulletText}>{item}</Text>
                  </View>
                ))}
              </View>
            ) : null}
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Salin untuk WhatsApp"
            onPress={() => void handleCopy()}
            style={({ pressed }) => [
              styles.copyButton,
              pressed && styles.pressed,
            ]}
          >
            <Ionicons
              name={isCopied ? "checkmark-outline" : "copy-outline"}
              size={18}
              color={Colors.primary}
            />
            <Text style={styles.copyButtonText}>
              {isCopied ? "Tersalin ke Clipboard" : "Salin untuk WhatsApp"}
            </Text>
          </Pressable>
        </>
      ) : (
        <View style={styles.emptyBox}>
          <Text style={styles.emptyText}>
            Pilih periode lalu tekan Buat Ringkasan AI untuk merangkum kondisi
            posko, stok gudang kritis, dan distribusi secara otomatis.
          </Text>
        </View>
      )}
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
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: Spacing.sm,
    flexWrap: "wrap",
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.xs,
  },
  title: {
    fontSize: 16,
    fontWeight: "700",
    color: Colors.text,
  },
  generateButton: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.primaryContainer,
  },
  generateButtonText: {
    fontSize: 13,
    fontWeight: "700",
    color: Colors.primary,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: Spacing.sm,
  },
  periodChip: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    backgroundColor: Colors.surface,
  },
  periodChipSelected: {
    borderColor: Colors.primary,
    backgroundColor: Colors.primary,
  },
  periodChipText: {
    fontSize: 13,
    fontWeight: "600",
    color: Colors.textSecondary,
  },
  periodChipTextSelected: {
    color: Colors.onPrimary,
  },
  summaryBox: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  metaText: {
    fontSize: 12,
    fontWeight: "600",
    color: Colors.textSecondary,
    fontVariant: ["tabular-nums"],
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.text,
  },
  listSection: {
    gap: 4,
    marginTop: Spacing.xs,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: Colors.primary,
  },
  bulletRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: Spacing.xs,
  },
  bulletDot: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.text,
  },
  bulletText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
    color: Colors.text,
  },
  copyButton: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: Spacing.sm,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.primary,
    backgroundColor: Colors.primaryContainer,
  },
  copyButtonText: {
    fontSize: 14,
    fontWeight: "700",
    color: Colors.primary,
  },
  emptyBox: {
    padding: Spacing.md,
    borderRadius: Radius.lg,
    backgroundColor: Colors.surfaceLow,
  },
  emptyText: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
  pressed: {
    opacity: 0.85,
  },
  disabled: {
    opacity: 0.6,
  },
});
