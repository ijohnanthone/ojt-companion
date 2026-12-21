import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CARD_SHADOW, COLORS, HER_PIN, ME_PIN, USER_ROLE_KEY } from '../components/theme';
import { getSetting, setSetting } from '../lib/db';
import { syncRollingNotifications } from '../lib/notificationScheduler';
import { registerPushTokenForRole } from '../lib/pushNotify';

type RoleOption = 'her' | 'me';

export default function IndexScreen() {
  const [checking, setChecking] = useState(true);
  const [selectedRole, setSelectedRole] = useState<RoleOption>('her');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const stored = await getSetting(USER_ROLE_KEY);
        if (!mounted) return;
        if (stored === 'her') {
          router.replace('/(her)');
          return;
        }
        if (stored === 'me') {
          router.replace('/(me)');
          return;
        }
      } catch {
        // Show role selector if settings cannot be read yet
      } finally {
        if (mounted) setChecking(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const handleEnter = useCallback(async () => {
    if (saving) return;
    const expected = selectedRole === 'her' ? HER_PIN : ME_PIN;
    if (pin.trim() !== expected) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setError('That PIN didn’t match. Try your 4-digit code again.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await setSetting(USER_ROLE_KEY, selectedRole);
      void syncRollingNotifications().catch(() => {});
      void registerPushTokenForRole(selectedRole);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.replace(selectedRole === 'her' ? '/(her)' : '/(me)');
    } catch {
      setError('Could not save your choice. Please try again.');
      setSaving(false);
    }
  }, [pin, saving, selectedRole]);

  if (checking) {
    return (
      <SafeAreaView style={styles.loadingScreen}>
        <ActivityIndicator size="small" color={COLORS.roseDark} />
        <Text style={styles.loadingText}>Opening your cozy corner...</Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.hero}>
            <Text style={styles.heartMark}>♡</Text>
            <Text style={styles.title}>OJT Companion</Text>
            <Text style={styles.subtitle}>
              Quiet notes, warm voices, and little doodles waiting for you—even without signal.
            </Text>
          </View>

          <View style={[styles.card, CARD_SHADOW]}>
            <Text style={styles.sectionLabel}>Who is opening this phone?</Text>

            <View style={styles.roleRow}>
              <Pressable
                onPress={() => {
                  setSelectedRole('her');
                  setError(null);
                }}
                style={[styles.roleCard, selectedRole === 'her' && styles.roleCardActive]}
              >
                <Text style={styles.roleEmoji}>🌸</Text>
                <Text
                  style={[styles.roleTitle, selectedRole === 'her' && styles.roleTitleActive]}
                >
                  Her
                </Text>
                <Text
                  style={[styles.roleHint, selectedRole === 'her' && styles.roleHintActive]}
                >
                  Daily notes & comfort
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  setSelectedRole('me');
                  setError(null);
                }}
                style={[styles.roleCard, selectedRole === 'me' && styles.roleCardActive]}
              >
                <Text style={styles.roleEmoji}>💌</Text>
                <Text style={[styles.roleTitle, selectedRole === 'me' && styles.roleTitleActive]}>
                  Me
                </Text>
                <Text style={[styles.roleHint, selectedRole === 'me' && styles.roleHintActive]}>
                  Live notes & inbox
                </Text>
              </Pressable>
            </View>

            <View style={styles.pinWrap}>
              <Text style={styles.sectionLabel}>4-digit PIN</Text>
              <TextInput
                value={pin}
                onChangeText={(text) => {
                  setPin(text.replace(/[^0-9]/g, '').slice(0, 4));
                  if (error) setError(null);
                }}
                keyboardType="number-pad"
                secureTextEntry
                maxLength={4}
                placeholder="• • • •"
                placeholderTextColor={COLORS.rose}
                style={styles.pinInput}
                returnKeyType="done"
                onSubmitEditing={() => {
                  void handleEnter();
                }}
              />
            </View>

            {error ? <Text style={styles.errorText}>{error}</Text> : null}

            <Pressable
              onPress={() => {
                void handleEnter();
              }}
              disabled={pin.length < 4 || saving}
              style={({ pressed }) => [
                styles.enterBtn,
                (pin.length < 4 || saving) && styles.btnDisabled,
                pressed && styles.btnPressed,
              ]}
            >
              <Text style={styles.enterBtnText}>
                {saving
                  ? 'Entering...'
                  : selectedRole === 'her'
                    ? 'Enter My Space'
                    : 'Enter Companion View'}
              </Text>
            </Pressable>

            <Text style={styles.footerNote}>
              Saved locally once. You can switch later from Diagnostics.
            </Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  flex: {
    flex: 1,
  },
  loadingScreen: {
    flex: 1,
    backgroundColor: COLORS.bg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loadingText: {
    fontSize: 14,
    color: COLORS.textMuted,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 24,
    gap: 24,
  },
  hero: {
    alignItems: 'center',
    gap: 8,
  },
  heartMark: {
    fontSize: 40,
    color: COLORS.roseDark,
    lineHeight: 46,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: COLORS.text,
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 14,
    color: COLORS.textMuted,
    textAlign: 'center',
    lineHeight: 20,
    maxWidth: 300,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 20,
    gap: 18,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.7,
  },
  roleRow: {
    flexDirection: 'row',
    gap: 12,
  },
  roleCard: {
    flex: 1,
    backgroundColor: COLORS.bg,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    paddingVertical: 16,
    paddingHorizontal: 10,
    alignItems: 'center',
    gap: 4,
  },
  roleCardActive: {
    backgroundColor: COLORS.blush,
    borderColor: COLORS.roseDark,
  },
  roleEmoji: {
    fontSize: 24,
    marginBottom: 2,
  },
  roleTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.text,
  },
  roleTitleActive: {
    color: COLORS.roseDark,
  },
  roleHint: {
    fontSize: 11,
    color: COLORS.textMuted,
    textAlign: 'center',
  },
  roleHintActive: {
    color: COLORS.text,
  },
  pinWrap: {
    gap: 8,
  },
  pinInput: {
    backgroundColor: COLORS.bg,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    paddingVertical: 14,
    paddingHorizontal: 16,
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: 12,
    textAlign: 'center',
    color: COLORS.text,
  },
  errorText: {
    fontSize: 13,
    color: COLORS.roseDark,
    textAlign: 'center',
    fontWeight: '500',
  },
  enterBtn: {
    backgroundColor: COLORS.roseDark,
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: 'center',
  },
  enterBtnText: {
    color: COLORS.surface,
    fontSize: 15,
    fontWeight: '700',
  },
  btnDisabled: {
    opacity: 0.45,
  },
  btnPressed: {
    opacity: 0.85,
  },
  footerNote: {
    fontSize: 12,
    color: COLORS.textMuted,
    textAlign: 'center',
  },
});
