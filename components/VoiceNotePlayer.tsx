import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { getCachedComfortVoice } from '../lib/db';
import { getMediaEntry } from '../lib/mediaRegistry';
import { COLORS, formatDuration } from './theme';

export type VoiceNotePlayerProps = {
  audioKey?: string | null | undefined;
  uri?: string | null | undefined;
  label?: string;
  durationSec?: number;
  compact?: boolean;
  refreshToken?: number;
};

export function VoiceNotePlayer({
  audioKey,
  uri,
  label,
  durationSec,
  compact = false,
  refreshToken = 0,
}: VoiceNotePlayerProps) {
  const [cachedClip, setCachedClip] = useState<{ uri: string; durationSec: number } | null>(null);

  useEffect(() => {
    let mounted = true;
    if (uri || !audioKey) {
      setCachedClip(null);
      return;
    }
    getCachedComfortVoice(audioKey)
      .then((row) => {
        if (!mounted) return;
        if (row && row.voice_uri) {
          setCachedClip({ uri: row.voice_uri, durationSec: row.duration_sec });
        } else {
          setCachedClip(null);
        }
      })
      .catch(() => {
        if (mounted) setCachedClip(null);
      });
    return () => {
      mounted = false;
    };
  }, [audioKey, uri, refreshToken]);

  const entry = uri ? null : getMediaEntry(audioKey);
  const effectiveUri = uri ?? cachedClip?.uri ?? null;
  const source = effectiveUri ? { uri: effectiveUri } : (entry?.source ?? null);
  const displayLabel = label ?? entry?.label ?? 'Voice note';
  const fallbackDuration =
    durationSec ?? (cachedClip?.durationSec ? cachedClip.durationSec : entry?.durationSec) ?? 0;
  const player = useAudioPlayer(source);
  const status = useAudioPlayerStatus(player);

  const handleTogglePlay = useCallback(async () => {
    if (!source) return;
    if (status.playing) {
      player.pause();
      return;
    }
    const duration = status.duration > 0 ? status.duration : fallbackDuration;
    if (status.didJustFinish || (duration > 0 && status.currentTime >= duration - 0.1)) {
      await player.seekTo(0);
    }
    player.play();
  }, [fallbackDuration, player, source, status.currentTime, status.didJustFinish, status.duration, status.playing]);

  const handleReplay = useCallback(async () => {
    if (!source) return;
    await player.seekTo(0);
    player.play();
  }, [player, source]);

  if (!effectiveUri && !entry) {
    return null;
  }

  if (!source) {
    return (
      <View style={[styles.card, styles.placeholderCard, compact && styles.cardCompact]}>
        <View style={styles.placeholderIcon}>
          <Text style={styles.placeholderIconText}>♪</Text>
        </View>
        <View style={styles.meta}>
          <Text style={[styles.label, compact && styles.labelCompact]} numberOfLines={1}>
            {displayLabel}
          </Text>
          <Text style={styles.subLabel}>
            Wala pang voice clip dito — magda-download agad pag nag-send siya at may signal
          </Text>
        </View>
      </View>
    );
  }

  const totalSec = status.duration > 0 ? status.duration : fallbackDuration;
  const currentSec = Math.min(status.currentTime || 0, totalSec);
  const progressPct = totalSec > 0 ? Math.max(0, Math.min(100, (currentSec / totalSec) * 100)) : 0;

  return (
    <View style={[styles.card, compact && styles.cardCompact]}>
      <View style={styles.row}>
        <Pressable
          onPress={() => {
            void handleTogglePlay();
          }}
          style={({ pressed }) => [
            styles.playButton,
            compact && styles.playButtonCompact,
            pressed && styles.buttonPressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel={status.playing ? 'Pause voice note' : 'Play voice note'}
        >
          <Text style={styles.playButtonText}>{status.playing ? '❚❚' : '▶'}</Text>
        </Pressable>

        <View style={styles.meta}>
          <Text style={[styles.label, compact && styles.labelCompact]} numberOfLines={1}>
            {displayLabel}
          </Text>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${progressPct}%` }]} />
          </View>
          <View style={styles.timeRow}>
            <Text style={styles.timeText}>{formatDuration(currentSec)}</Text>
            <Text style={styles.timeText}>{formatDuration(totalSec)}</Text>
          </View>
        </View>

        <Pressable
          onPress={() => {
            void handleReplay();
          }}
          style={({ pressed }) => [styles.replayButton, pressed && styles.buttonPressed]}
          accessibilityRole="button"
          accessibilityLabel="Replay voice note"
        >
          <Text style={styles.replayText}>↺</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.blush,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
  },
  cardCompact: {
    padding: 10,
    borderRadius: 14,
  },
  placeholderCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  placeholderIcon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  placeholderIconText: {
    fontSize: 18,
    color: COLORS.roseDark,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  playButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: COLORS.roseDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playButtonCompact: {
    width: 36,
    height: 36,
    borderRadius: 18,
  },
  playButtonText: {
    color: COLORS.surface,
    fontSize: 15,
    fontWeight: '700',
  },
  buttonPressed: {
    opacity: 0.82,
    transform: [{ scale: 0.96 }],
  },
  meta: {
    flex: 1,
    gap: 4,
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.text,
  },
  labelCompact: {
    fontSize: 13,
  },
  subLabel: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  progressTrack: {
    height: 6,
    backgroundColor: COLORS.surface,
    borderRadius: 999,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: COLORS.border,
    marginTop: 2,
  },
  progressFill: {
    height: '100%',
    backgroundColor: COLORS.roseDark,
    borderRadius: 999,
  },
  timeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  timeText: {
    fontSize: 11,
    color: COLORS.textMuted,
    fontVariant: ['tabular-nums'],
  },
  replayButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  replayText: {
    fontSize: 17,
    color: COLORS.roseDark,
    fontWeight: '600',
  },
});
