import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import { api } from '@/api/client';
import { getApiErrorMessage } from '@/api/errors';
import { FormInput } from '@/components/ui/FormInput';
import { FormModal } from '@/components/ui/FormModal';
import { Colors } from '@/constants/theme';
import type { PengirimanPosko } from '@/types/posko';

interface ReturPengirimanModalProps {
  visible: boolean;
  pengiriman: PengirimanPosko | null;
  onClose: () => void;
  onSuccess: (updated: PengirimanPosko) => void;
}

export function ReturPengirimanModal({
  visible,
  pengiriman,
  onClose,
  onSuccess,
}: ReturPengirimanModalProps) {
  if (!visible || !pengiriman) return null;
  return (
    <ReturPengirimanForm
      pengiriman={pengiriman}
      onClose={onClose}
      onSuccess={onSuccess}
    />
  );
}

function ReturPengirimanForm({
  pengiriman,
  onClose,
  onSuccess,
}: {
  pengiriman: PengirimanPosko;
  onClose: () => void;
  onSuccess: (updated: PengirimanPosko) => void;
}) {
  const [alasanRetur, setAlasanRetur] = useState(
    () => pengiriman.alasan_retur ?? ''
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (saving) return;
    const cleaned = alasanRetur.trim();
    if (!cleaned) {
      setError('Alasan retur wajib diisi.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const { data } = await api.patch<PengirimanPosko>(
        `/pengiriman/${pengiriman.id}/retur`,
        { alasan_retur: cleaned }
      );
      onSuccess(data);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Gagal mengonfirmasi retur pengiriman.'));
    } finally {
      setSaving(false);
    }
  };

  const kodeLabel = pengiriman.kode_trx ?? `#${pengiriman.id}`;

  return (
    <FormModal
      visible
      title="Konfirmasi Retur ke Gudang"
      onClose={onClose}
      onSubmit={() => void handleSubmit()}
      submitLabel="Konfirmasi Retur"
      submitting={saving}
      error={error}>
      <Text style={styles.description}>
        Konfirmasi bahwa barang dari pengiriman {kodeLabel} telah kembali ke
        gudang utama. Stok barang akan dikembalikan ke stok gudang dan status
        pengiriman menjadi Gagal Retur.
      </Text>
      <FormInput
        label="Alasan Retur"
        value={alasanRetur}
        onChangeText={(value) => {
          setAlasanRetur(value);
          if (error) setError(null);
        }}
        placeholder="Contoh: barang sudah kembali ke gudang utama"
        multiline
        editable={!saving}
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
