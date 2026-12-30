import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Colors, Radius, Spacing } from '@/constants/theme';

interface QrScannerModalProps {
  visible: boolean;
  onClose: () => void;
  onScanned: (code: string) => void;
}

export function QrScannerModal({
  visible,
  onClose,
  onScanned,
}: QrScannerModalProps) {
  if (!visible) return null;
  return <QrScannerContent onClose={onClose} onScanned={onScanned} />;
}

function QrScannerContent({
  onClose,
  onScanned,
}: Omit<QrScannerModalProps, 'visible'>) {
  const [permission, requestPermission] = useCameraPermissions();
  const [torchOn, setTorchOn] = useState(false);
  const handledRef = useRef(false);

  const handleRequestPermission = async () => {
    if (permission && !permission.canAskAgain) {
      await Linking.openSettings();
      return;
    }
    await requestPermission();
  };

  const handleBarCodeScanned = (result: { data: string }) => {
    if (handledRef.current) return;
    const code = result.data?.trim();
    if (!code) return;
    handledRef.current = true;
    onScanned(code);
    onClose();
  };

  return (
    <Modal
      visible
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent>
      <View style={styles.screen}>
        <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>Scan QR Koordinator</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Tutup pemindai QR"
              hitSlop={8}
              onPress={onClose}
              style={styles.iconButton}>
              <Ionicons name="close" size={26} color={Colors.onPrimary} />
            </Pressable>
          </View>

          {!permission ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={Colors.onPrimary} />
              <Text style={styles.helperText}>Memeriksa izin kamera...</Text>
            </View>
          ) : !permission.granted ? (
            <View style={styles.center}>
              <View style={styles.permissionIcon}>
                <Ionicons
                  name="qr-code-outline"
                  size={32}
                  color={Colors.primary}
                />
              </View>
              <Text style={styles.permissionTitle}>Izin Kamera Diperlukan</Text>
              <Text style={styles.helperText}>
                Kamera digunakan untuk memindai QR Code verifikasi dari layar
                koordinator posko.
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  permission.canAskAgain
                    ? 'Izinkan Kamera'
                    : 'Buka Pengaturan Aplikasi'
                }
                onPress={() => void handleRequestPermission()}
                style={({ pressed }) => [
                  styles.permissionButton,
                  pressed && styles.pressed,
                ]}>
                <Text style={styles.permissionButtonText}>
                  {permission.canAskAgain
                    ? 'Izinkan Kamera'
                    : 'Buka Pengaturan Aplikasi'}
                </Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.cameraArea}>
              <CameraView
                style={StyleSheet.absoluteFill}
                facing="back"
                enableTorch={torchOn}
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={handleBarCodeScanned}
              />

              <View style={styles.topActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    torchOn ? 'Matikan lampu kamera' : 'Nyalakan lampu kamera'
                  }
                  accessibilityState={{ selected: torchOn }}
                  onPress={() => setTorchOn((current) => !current)}
                  style={({ pressed }) => [
                    styles.torchButton,
                    torchOn && styles.torchButtonActive,
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons
                    name={torchOn ? 'flashlight' : 'flashlight-outline'}
                    size={20}
                    color={torchOn ? Colors.primary : Colors.onPrimary}
                  />
                  <Text
                    style={[
                      styles.torchText,
                      torchOn && styles.torchTextActive,
                    ]}>
                    {torchOn ? 'Lampu Aktif' : 'Lampu'}
                  </Text>
                </Pressable>
              </View>

              <View pointerEvents="none" style={styles.overlay}>
                <View style={styles.scanFrame} />
                <Text style={styles.scanHint}>
                  Arahkan kamera ke QR Code dinamis di layar koordinator posko.
                </Text>
              </View>
            </View>
          )}
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#0B0D10',
  },
  safe: {
    flex: 1,
  },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: Spacing.pageMargin,
    paddingRight: Spacing.sm,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: Colors.onPrimary,
  },
  iconButton: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.md,
    paddingHorizontal: Spacing.xl,
  },
  permissionIcon: {
    width: 64,
    height: 64,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.xl,
    backgroundColor: Colors.primaryContainer,
  },
  permissionTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: Colors.onPrimary,
    textAlign: 'center',
  },
  helperText: {
    fontSize: 14,
    lineHeight: 20,
    color: Colors.outlineVariant,
    textAlign: 'center',
  },
  permissionButton: {
    minHeight: 48,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.lg,
    backgroundColor: Colors.onPrimary,
  },
  permissionButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.primary,
  },
  cameraArea: {
    flex: 1,
  },
  topActions: {
    position: 'absolute',
    top: Spacing.md,
    right: Spacing.pageMargin,
  },
  torchButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(11, 13, 16, 0.6)',
  },
  torchButtonActive: {
    backgroundColor: Colors.onPrimary,
  },
  torchText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.onPrimary,
  },
  torchTextActive: {
    color: Colors.primary,
  },
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.lg,
    paddingHorizontal: Spacing.xl,
  },
  scanFrame: {
    width: 240,
    height: 240,
    borderRadius: Radius.xl,
    borderWidth: 3,
    borderColor: Colors.onPrimary,
    backgroundColor: 'transparent',
  },
  scanHint: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
    color: Colors.onPrimary,
    textAlign: 'center',
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: 'rgba(11, 13, 16, 0.68)',
    overflow: 'hidden',
  },
  pressed: {
    opacity: 0.8,
  },
});
