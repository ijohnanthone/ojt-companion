import { Directory, File, Paths } from 'expo-file-system';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';

export const JOURNAL_PHOTOS_DIR_NAME = 'journal_photos';
export const JOURNAL_PHOTO_MAX_WIDTH = 720;
export const JOURNAL_PHOTO_JPEG_QUALITY = 0.6;

export type StoredJournalPhoto = {
  uri: string;
  sizeBytes: number;
  width: number;
  height: number;
};

/**
 * Ensures the permanent journal_photos directory exists under Paths.document.
 */
export function ensureJournalPhotosDir(): Directory {
  const dir = new Directory(Paths.document, JOURNAL_PHOTOS_DIR_NAME);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

/**
 * Compresses any picked photo to 720px wide JPEG @ 0.60 quality (~60-90 KB)
 * and moves it permanently into Paths.document/journal_photos/<entryId>.jpg.
 */
export async function processAndStoreJournalPhoto(
  sourceUri: string,
  entryId: string
): Promise<StoredJournalPhoto> {
  const dir = ensureJournalPhotosDir();

  const manipulated = await manipulateAsync(
    sourceUri,
    [{ resize: { width: JOURNAL_PHOTO_MAX_WIDTH } }],
    { compress: JOURNAL_PHOTO_JPEG_QUALITY, format: SaveFormat.JPEG }
  );

  const safeId = entryId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const destFile = new File(dir, `${safeId}.jpg`);
  const srcFile = new File(manipulated.uri);

  if (destFile.exists) {
    destFile.delete();
  }

  try {
    await srcFile.move(destFile);
  } catch {
    // Fallback if Android cache and document live on different mount points
    await srcFile.copy(destFile);
    try {
      if (srcFile.exists) srcFile.delete();
    } catch {
      // Non-fatal temp cleanup
    }
  }

  const info = destFile.info();
  return {
    uri: destFile.uri,
    sizeBytes: info.exists && typeof info.size === 'number' ? info.size : 0,
    width: manipulated.width,
    height: manipulated.height,
  };
}

/**
 * Reads a permanently stored JPEG photo as a Base64 string for RTDB Lane 2 upload.
 */
export async function readJournalPhotoBase64(photoUri: string): Promise<string> {
  const file = new File(photoUri);
  if (!file.exists) {
    throw new Error(`Journal photo missing on disk: ${photoUri}`);
  }
  return await file.base64();
}

export function deleteJournalPhoto(photoUri: string | null | undefined): void {
  if (!photoUri) return;
  try {
    const file = new File(photoUri);
    if (file.exists) {
      file.delete();
    }
  } catch {
    // Non-fatal cleanup
  }
}
