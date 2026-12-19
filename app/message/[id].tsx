import { router, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CARD_SHADOW, COLORS } from '../../components/theme';
import { VoiceNotePlayer } from '../../components/VoiceNotePlayer';
import { getMessageById, ResolvedMessage } from '../../lib/messageEngine';

export default function MessageDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [message, setMessage] = useState<ResolvedMessage | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    const rawId = Array.isArray(id) ? id[0] : id;
    if (!rawId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    getMessageById(rawId)
      .then((res) => {
        if (mounted) setMessage(res);
      })
      .catch(() => {
        if (mounted) setMessage(null);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [id]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  }, []);

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.topBar}>
        <Pressable onPress={handleBack} style={styles.backBtn}>
          <Text style={styles.backBtnText}>← Back</Text>
        </Pressable>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="small" color={COLORS.roseDark} />
        </View>
      ) : !message ? (
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>This note couldn’t be opened</Text>
          <Text style={styles.emptySub}>Try returning home to read today’s notes.</Text>
          <Pressable onPress={handleBack} style={styles.fallbackBtn}>
            <Text style={styles.fallbackBtnText}>Go Home</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.scrollContent}>
          <View style={[styles.stationery, CARD_SHADOW]}>
            <View style={styles.badgeRow}>
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{message.badgeLabel}</Text>
              </View>
              <Text style={styles.dateText}>{message.dateKey}</Text>
            </View>

            <View style={styles.divider} />

            <Text style={styles.title}>{message.title}</Text>
            {message.photoBase64 ? (
              <Image
                source={{ uri: `data:image/jpeg;base64,${message.photoBase64}` }}
                style={styles.photo}
                resizeMode="cover"
              />
            ) : null}
            <Text style={styles.body}>{message.body}</Text>

            {message.voiceUri ? (
              <View style={styles.audioWrap}>
                <VoiceNotePlayer uri={message.voiceUri} label="Voice note from him" />
              </View>
            ) : message.audioKey ? (
              <View style={styles.audioWrap}>
                <VoiceNotePlayer audioKey={message.audioKey} />
              </View>
            ) : null}

            <View style={styles.signOff}>
              <Text style={styles.signOffHeart}>♡</Text>
              <Text style={styles.signOffText}>Always right here with you</Text>
            </View>
          </View>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  topBar: {
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 8,
  },
  backBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  backBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.text,
  },
  emptySub: {
    fontSize: 14,
    color: COLORS.textMuted,
    textAlign: 'center',
  },
  fallbackBtn: {
    marginTop: 8,
    backgroundColor: COLORS.roseDark,
    paddingHorizontal: 20,
    paddingVertical: 11,
    borderRadius: 12,
  },
  fallbackBtnText: {
    color: COLORS.surface,
    fontWeight: '700',
    fontSize: 14,
  },
  scrollContent: {
    padding: 20,
    paddingBottom: 36,
  },
  stationery: {
    backgroundColor: COLORS.surface,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 24,
    gap: 16,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  badge: {
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.roseDark,
  },
  dateText: {
    fontSize: 12,
    color: COLORS.textMuted,
    fontVariant: ['tabular-nums'],
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
    opacity: 0.7,
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    color: COLORS.text,
    lineHeight: 31,
  },
  body: {
    fontSize: 16,
    color: COLORS.text,
    lineHeight: 26,
  },
  photo: {
    width: '100%',
    height: 240,
    borderRadius: 16,
    backgroundColor: COLORS.blush,
  },
  audioWrap: {
    marginTop: 6,
  },
  signOff: {
    marginTop: 10,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    alignItems: 'center',
    gap: 2,
  },
  signOffHeart: {
    fontSize: 20,
    color: COLORS.rose,
  },
  signOffText: {
    fontSize: 12,
    color: COLORS.textMuted,
    fontStyle: 'italic',
  },
});
