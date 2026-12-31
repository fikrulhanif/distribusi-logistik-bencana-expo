import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import {
  ImageManipulator,
  SaveFormat,
} from 'expo-image-manipulator';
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

export interface BuktiFoto {
  uri: string;
  fileName: string;
  mimeType: string;
}

interface KameraBuktiModalProps {
  visible: boolean;
  pengirimanId: number;
  title?: string;
  caption?: string;
  fileNamePrefix?: string;
  permissionDescription?: string;
  onClose: () => void;
  onCaptured: (foto: BuktiFoto) => void;
}

export function KameraBuktiModal({
  visible,
  pengirimanId,
  title,
  caption,
  fileNamePrefix,
  permissionDescription,
  onClose,
  onCaptured,
}: KameraBuktiModalProps) {
  if (!visible) return null;
  return (
    <KameraBuktiContent
      pengirimanId={pengirimanId}
      title={title}
      caption={caption}
      fileNamePrefix={fileNamePrefix}
      permissionDescription={permissionDescription}
      onClose={onClose}
      onCaptured={onCaptured}
    />
  );
}

function KameraBuktiContent({
  pengirimanId,
  title = 'Ambil Foto Bukti',
  caption = 'Pastikan barang dan kondisi serah-terima terlihat jelas.',
  fileNamePrefix = 'bukti',
  permissionDescription = 'Foto bukti serah-terima wajib diambil langsung dari kamera. Aplikasi tidak menyediakan akses galeri.',
  onClose,
  onCaptured,
}: Omit<KameraBuktiModalProps, 'visible'>) {
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleRequestPermission = async () => {
    if (permission && !permission.canAskAgain) {
      await Linking.openSettings();
      return;
    }
    await requestPermission();
  };

  const handleCapture = async () => {
    if (!cameraRef.current || capturing || !ready) return;
    setCapturing(true);
    setError(null);
    try {
      const picture = await cameraRef.current.takePictureAsync({
        quality: 1,
        shutterSound: false,
      });
      if (!picture?.uri) {
        throw new Error('Foto tidak tersedia.');
      }

      let savedUri: string | null = null;
      const context = ImageManipulator.manipulate(picture.uri);
      try {
        context.resize({ width: 1024 });
        const rendered = await context.renderAsync();
        try {
          const saved = await rendered.saveAsync({
            compress: 0.7,
            format: SaveFormat.JPEG,
          });
          savedUri = saved.uri;
        } finally {
          rendered.release();
        }
      } finally {
        context.release();
      }

      if (!savedUri) {
        throw new Error('Foto tidak tersedia.');
      }

      onCaptured({
        uri: savedUri,
        fileName: `${fileNamePrefix}_${pengirimanId}_${Date.now()}.jpg`,
        mimeType: 'image/jpeg',
      });
      onClose();
    } catch {
      setError('Gagal mengambil foto bukti. Coba lagi.');
    } finally {
      setCapturing(false);
    }
  };

  return (
    <Modal
      visible
      animationType="slide"
      onRequestClose={capturing ? () => {} : onClose}
      statusBarTranslucent>
      <View style={styles.screen}>
        <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>{title}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Tutup kamera"
              disabled={capturing}
              hitSlop={8}
              onPress={onClose}
              style={styles.closeButton}>
              <Ionicons name="close" size={26} color={Colors.onPrimary} />
            </Pressable>
          </View>

          {!permission ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={Colors.onPrimary} />
              <Text style={styles.permissionText}>Memeriksa izin kamera...</Text>
            </View>
          ) : !permission.granted ? (
            <View style={styles.center}>
              <View style={styles.permissionIcon}>
                <Ionicons
                  name="camera-outline"
                  size={32}
                  color={Colors.primary}
                />
              </View>
              <Text style={styles.permissionTitle}>Izin Kamera Diperlukan</Text>
              <Text style={styles.permissionText}>
                {permissionDescription}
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
                ref={cameraRef}
                style={StyleSheet.absoluteFill}
                facing="back"
                onCameraReady={() => setReady(true)}
              />

              <View pointerEvents="none" style={styles.guideFrame} />

              <View style={styles.bottomBar}>
                {error ? (
                  <View style={styles.errorBox}>
                    <Text style={styles.errorText}>{error}</Text>
                  </View>
                ) : (
                  <Text style={styles.caption}>
                    {caption}
                  </Text>
                )}

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Ambil Foto"
                  accessibilityState={{ disabled: capturing || !ready }}
                  disabled={capturing || !ready}
                  onPress={() => void handleCapture()}
                  style={({ pressed }) => [
                    styles.shutter,
                    pressed && styles.pressed,
                    (capturing || !ready) && styles.disabled,
                  ]}>
                  {capturing ? (
                    <ActivityIndicator size="small" color={Colors.primary} />
                  ) : (
                    <View style={styles.shutterInner} />
                  )}
                </Pressable>
                <Text style={styles.shutterLabel}>
                  {capturing ? 'Memproses Foto...' : 'Ambil Foto'}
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
  closeButton: {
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
  permissionText: {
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
  guideFrame: {
    position: 'absolute',
    top: '24%',
    left: '10%',
    right: '10%',
    aspectRatio: 4 / 3,
    borderRadius: Radius.xl,
    borderWidth: 2,
    borderColor: Colors.onPrimary,
    opacity: 0.7,
  },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    gap: Spacing.sm,
    paddingHorizontal: Spacing.pageMargin,
    paddingTop: Spacing.lg,
    paddingBottom: Spacing.lg,
    backgroundColor: 'rgba(11, 13, 16, 0.72)',
  },
  caption: {
    fontSize: 13,
    lineHeight: 18,
    color: Colors.onPrimary,
    textAlign: 'center',
  },
  errorBox: {
    alignSelf: 'stretch',
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: Radius.md,
    backgroundColor: Colors.danger,
  },
  errorText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.onPrimary,
    textAlign: 'center',
  },
  shutter: {
    width: 72,
    height: 72,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.full,
    borderWidth: 4,
    borderColor: Colors.onPrimary,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
  },
  shutterInner: {
    width: 52,
    height: 52,
    borderRadius: Radius.full,
    backgroundColor: Colors.onPrimary,
  },
  shutterLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.onPrimary,
  },
  pressed: {
    opacity: 0.8,
  },
  disabled: {
    opacity: 0.55,
  },
});
