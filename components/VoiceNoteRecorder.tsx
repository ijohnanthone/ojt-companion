import {
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  deleteVoiceNoteFile,
  VOICE_MAX_DURATION_SEC,
  VOICE_RECORDING_OPTIONS,
} from '../lib/voiceMedia';
import { COLORS, formatDuration } from './theme';
import { VoiceNotePlayer } from './VoiceNotePlayer';

export type RecordedVoiceClip = {
  uri: string;
  durationSec: number;
};

export type VoiceNoteRecorderProps = {
  value: RecordedVoiceClip | null;
  onChange: (next: RecordedVoiceClip | null) => void;
};

export function VoiceNoteRecorder({ value, onChange }: VoiceNoteRecorderProps) {
  const recorder = useAudioRecorder(VOICE_RECORDING_OPTIONS);
  const recorderState = useAudioRecorderState(recorder, 250);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const autoStopTriggeredRef = useRef(false);

  const elapsedSec = Math.min(
    VOICE_MAX_DURATION_SEC,
    Math.floor((recorderState.durationMillis || 0) / 1000)
  );
  const isRecording = recorderState.isRecording;

  const stopRecording = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const durationBeforeStop = Math.max(
        1,
        Math.min(
          VOICE_MAX_DURATION_SEC,
          Math.round((recorderState.durationMillis || 1000) / 1000)
        )
      );
      await recorder.stop();
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
      const uri = recorder.uri;
      if (uri) {
        onChange({ uri, durationSec: durationBeforeStop });
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } else {
        setError('Could not save recording. Please try again.');
      }
    } catch {
      setError('Could not stop recording cleanly.');
    } finally {
      autoStopTriggeredRef.current = false;
      setBusy(false);
    }
  }, [busy, onChange, recorder, recorderState.durationMillis]);

  useEffect(() => {
    if (
      isRecording &&
      (recorderState.durationMillis || 0) >= VOICE_MAX_DURATION_SEC * 1000 &&
      !autoStopTriggeredRef.current
    ) {
      autoStopTriggeredRef.current = true;
      void stopRecording();
    }
  }, [isRecording, recorderState.durationMillis, stopRecording]);

  const startRecording = useCallback(async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        setError('Microphone permission is needed to record a voice note.');
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      autoStopTriggeredRef.current = false;
      recorder.record();
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {
      setError('Could not start microphone recording.');
    } finally {
      setBusy(false);
    }
  }, [busy, recorder]);

  const handleDelete = useCallback(() => {
    if (value?.uri) {
      deleteVoiceNoteFile(value.uri);
    }
    onChange(null);
    setError(null);
  }, [onChange, value]);

  if (value) {
    return (
      <View style={styles.wrap}>
        <VoiceNotePlayer
          uri={value.uri}
          label="Recorded voice note"
          durationSec={value.durationSec}
          compact
        />
        <Pressable onPress={handleDelete} style={styles.deleteBtn}>
          <Text style={styles.deleteBtnText}>Delete voice note</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      {isRecording ? (
        <View style={styles.recordingBox}>
          <View style={styles.recordingLeft}>
            <View style={styles.recDot} />
            <Text style={styles.recText}>
              Recording {formatDuration(elapsedSec)} / {formatDuration(VOICE_MAX_DURATION_SEC)}
            </Text>
          </View>
          <Pressable
            onPress={() => {
              void stopRecording();
            }}
            disabled={busy}
            style={({ pressed }) => [styles.stopBtn, pressed && styles.pressed]}
          >
            <Text style={styles.stopBtnText}>Stop</Text>
          </Pressable>
        </View>
      ) : (
        <Pressable
          onPress={() => {
            void startRecording();
          }}
          disabled={busy}
          style={({ pressed }) => [styles.recordBtn, pressed && styles.pressed]}
        >
          <Text style={styles.recordBtnText}>
            🎙 Record Voice Note (max {VOICE_MAX_DURATION_SEC}s)
          </Text>
        </Pressable>
      )}
      {error ? <Text style={styles.errorText}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: 8,
  },
  recordBtn: {
    backgroundColor: COLORS.blush,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderStyle: 'dashed',
    paddingVertical: 11,
    alignItems: 'center',
  },
  recordBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  recordingBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.blush,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: COLORS.roseDark,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  recordingLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  recDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: COLORS.roseDark,
  },
  recText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.text,
    fontVariant: ['tabular-nums'],
  },
  stopBtn: {
    backgroundColor: COLORS.roseDark,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  stopBtnText: {
    color: COLORS.surface,
    fontSize: 12,
    fontWeight: '700',
  },
  deleteBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  deleteBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.roseDark,
  },
  errorText: {
    fontSize: 12,
    color: COLORS.roseDark,
  },
  pressed: {
    opacity: 0.85,
  },
});
