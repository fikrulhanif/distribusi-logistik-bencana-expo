import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { FormInput } from '@/components/ui/FormInput';
import { FormModal } from '@/components/ui/FormModal';
import { Colors } from '@/constants/theme';
import type { PengirimanPosko } from '@/types/posko';

interface LaporGagalModalProps {
  visible: boolean;
  pengiriman: PengirimanPosko | null;
  onClose: () => void;
  onSuccess: (updated: PengirimanPosko) => void;
}

export function LaporGagalModal({
  visible,
  pengiriman,
  onClose,
  onSuccess,
}: LaporGagalModalProps) {
  if (!visible || !pengiriman) return null;
  return (
    <LaporGagalForm
      pengiriman={pengiriman}
      onClose={onClose}
      onSuccess={onSuccess}
    />
  );
}

function LaporGagalForm({
  pengiriman,
  onClose,
  onSuccess,
}: {
  pengiriman: PengirimanPosko;
  onClose: () => void;
  onSuccess: (updated: PengirimanPosko) => void;
}) {
  const [alasan, setAlasan] = useState(() => pengiriman.alasan_retur ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const kodeLabel = pengiriman.kode_trx ?? `#${pengiriman.id}`;

  const handleSubmit = async () => {
    if (saving) return;
    const cleaned = alasan.trim();
    if (!cleaned) {
      setError('Alasan kendala atau kegagalan wajib diisi.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const { data } = await api.post<PengirimanPosko>(
        `/pengiriman/${pengiriman.id}/lapor-gagal`,
        { alasan_retur: cleaned }
      );
      onSuccess(data);
    } catch (err) {
      setError(
        getApiErrorMessage(err, 'Gagal mengirim laporan kendala pengiriman.')
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormModal
      visible
      title="Laporkan Kendala / Gagal"
      onClose={onClose}
      onSubmit={() => void handleSubmit()}
      submitLabel="Kirim Laporan Kendala"
      submitting={saving}
      error={error}>
      <Text style={styles.description}>
        Laporkan kendala pada pengiriman {kodeLabel}. Status pengiriman tetap
        Dalam Perjalanan sampai admin gudang menindaklanjuti retur setelah
        barang kembali ke gudang utama.
      </Text>
      <FormInput
        label="Alasan Kendala / Gagal"
        value={alasan}
        onChangeText={(value) => {
          setAlasan(value);
          if (error) setError(null);
        }}
        placeholder="Contoh: jalan menuju posko terputus banjir"
        multiline
        editable={!saving}
        maxLength={500}
      />
    </FormModal>
  );
}

const styles = StyleSheet.create({
  description: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.textSecondary,
  },
});
