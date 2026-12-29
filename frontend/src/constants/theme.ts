import { Platform } from 'react-native';

export const Colors = {
  background: '#F9F9FC',
  surface: '#FFFFFF',
  surfaceLow: '#F3F3F6',
  surfaceContainer: '#EEEDF1',
  primary: '#0F3D5E',
  onPrimary: '#FFFFFF',
  primaryContainer: '#CEE5FF',
  onPrimaryContainer: '#001D33',
  secondary: '#52606F',
  onSecondary: '#FFFFFF',
  secondaryContainer: '#D5E4F6',
  onSecondaryContainer: '#24323F',
  text: '#1A1C1E',
  textSecondary: '#42474E',
  outline: '#72777E',
  outlineVariant: '#C2C7CE',
  statusMendesak: '#DC2626',
  statusSiaga: '#D97706',
  statusAman: '#16A34A',
  danger: '#DC2626',
  dangerContainer: '#FFDAD6',
  onDangerContainer: '#93000B',
  warningContainer: '#FFDCC3',
  onWarningContainer: '#2F1500',
  successContainer: '#C5FFC8',
  onSuccessContainer: '#002109',
} as const;

export const Spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  section: 32,
  pageMargin: 16,
} as const;

export const Radius = {
  sm: 6,
  md: 8,
  lg: 12,
  xl: 16,
  full: 9999,
} as const;

export const MonoFont = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'monospace',
});
