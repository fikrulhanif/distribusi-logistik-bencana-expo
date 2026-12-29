import { useState } from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';

import { Colors, Radius, Spacing } from '@/constants/theme';

interface FormInputProps extends Omit<TextInputProps, 'style'> {
  label: string;
  helper?: string;
  error?: string | null;
}

export function FormInput({
  label,
  helper,
  error,
  multiline,
  editable = true,
  onFocus,
  onBlur,
  ...rest
}: FormInputProps) {
  const [focused, setFocused] = useState(false);

  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        {...rest}
        multiline={multiline}
        editable={editable}
        placeholderTextColor={Colors.outline}
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
        style={[
          styles.input,
          multiline && styles.multilineInput,
          focused && styles.inputFocused,
          !editable && styles.inputDisabled,
          Boolean(error) && styles.inputError,
        ]}
      />
      {error ? (
        <Text style={styles.errorText}>{error}</Text>
      ) : helper ? (
        <Text style={styles.helperText}>{helper}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    gap: Spacing.xs,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
  },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    borderRadius: Radius.lg,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    fontSize: 14,
    color: Colors.text,
    backgroundColor: Colors.surface,
  },
  multilineInput: {
    minHeight: 88,
    textAlignVertical: 'top',
  },
  inputFocused: {
    borderColor: Colors.primary,
  },
  inputDisabled: {
    backgroundColor: Colors.surfaceLow,
    color: Colors.textSecondary,
  },
  inputError: {
    borderColor: Colors.danger,
  },
  helperText: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.textSecondary,
  },
  errorText: {
    fontSize: 12,
    lineHeight: 16,
    color: Colors.danger,
  },
});
