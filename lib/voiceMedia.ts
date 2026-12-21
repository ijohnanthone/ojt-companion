import { AudioQuality, IOSOutputFormat, RecordingOptions } from 'expo-audio';
import { Directory, File, Paths } from 'expo-file-system';

export const VOICE_NOTES_DIR_NAME = 'voice_notes';
export const VOICE_MAX_DURATION_SEC = 45;
export const VOICE_MAX_BASE64_BYTES = 180_000;

/**
 * Low-bandwidth mono AAC `.m4a` preset (~3 KB/s -> ~135 KB raw / ~180 KB Base64 at 45s).
 */
export const VOICE_RECORDING_OPTIONS: RecordingOptions = {
  extension: '.m4a',
  sampleRate: 22050,
  numberOfChannels: 1,
  bitRate: 24000,
  android: {
    outputFormat: 'mpeg4',
    audioEncoder: 'aac',
    sampleRate: 22050,
    maxFileSize: 135_000,
  },
  ios: {
    outputFormat: IOSOutputFormat.MPEG4AAC,
    audioQuality: AudioQuality.LOW,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  },
  web: {
    mimeType: 'audio/mp4',
    bitsPerSecond: 24000,
  },
};

export type StoredVoiceNote = {
  uri: string;
  durationSec: number;
  base64Length: number;
  sizeBytes: number;
};

export function ensureVoiceNotesDir(): Directory {
  const dir = new Directory(Paths.document, VOICE_NOTES_DIR_NAME);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function getFileSizeBytes(uri: string): number {
  const info = new File(uri).info();
  return info.exists && typeof info.size === 'number' ? info.size : 0;
}

/**
 * Moves a recorded `.m4a` clip into permanent `Paths.document/voice_notes/<entryId>.m4a`
 * and enforces the ~180 KB Base64 cap for weak-signal RTDB uploads.
 */
export async function storeRecordedVoiceNote(
  sourceUri: string,
  entryId: string,
  durationSec: number
): Promise<StoredVoiceNote> {
  const dir = ensureVoiceNotesDir();
  const destFile = new File(dir, `${sanitizeId(entryId)}.m4a`);
  const srcFile = new File(sourceUri);

  if (!srcFile.exists) {
    throw new Error('Recorded voice file was not found.');
  }

  if (destFile.exists) {
    destFile.delete();
  }

  try {
    await srcFile.move(destFile);
  } catch {
    await srcFile.copy(destFile);
    try {
      if (srcFile.exists) srcFile.delete();
    } catch {
      // Non-fatal temp cleanup
    }
  }

  const base64 = await destFile.base64();
  if (base64.length > VOICE_MAX_BASE64_BYTES) {
    try {
      if (destFile.exists) destFile.delete();
    } catch {
      // Non-fatal cleanup
    }
    throw new Error(
      `Voice note is slightly too large (${Math.round(base64.length / 1024)} KB). Please keep it under 45 seconds.`
    );
  }

  return {
    uri: destFile.uri,
    durationSec: Math.max(1, Math.min(VOICE_MAX_DURATION_SEC, Math.round(durationSec))),
    base64Length: base64.length,
    sizeBytes: getFileSizeBytes(destFile.uri),
  };
}

export async function readVoiceNoteBase64(voiceUri: string): Promise<string> {
  const file = new File(voiceUri);
  if (!file.exists) {
    throw new Error(`Voice note missing on disk: ${voiceUri}`);
  }
  return await file.base64();
}

/**
 * Returns the local URI for an already-cached voice note so sync never
 * redundantly rewrites existing `.m4a` files on disk.
 */
export function getExistingVoiceNoteUri(entryId: string): string | null {
  try {
    const file = new File(ensureVoiceNotesDir(), `${sanitizeId(entryId)}.m4a`);
    return file.exists ? file.uri : null;
  } catch {
    return null;
  }
}

/**
 * Decodes a Base64 `.m4a` payload to local permanent storage so VoiceNotePlayer
 * can play it 100% offline.
 */
export function saveBase64VoiceToLocal(base64: string, entryId: string): string {
  const dir = ensureVoiceNotesDir();
  const file = new File(dir, `${sanitizeId(entryId)}.m4a`);
  if (file.exists) {
    file.delete();
  }
  file.create({ overwrite: true });
  file.write(base64, { encoding: 'base64' });
  return file.uri;
}

export function deleteVoiceNoteFile(voiceUri: string | null | undefined): void {
  if (!voiceUri) return;
  try {
    const file = new File(voiceUri);
    if (file.exists) {
      file.delete();
    }
  } catch {
    // Non-fatal cleanup
  }
}
