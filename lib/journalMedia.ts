import { Directory, File, Paths } from 'expo-file-system';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';

export const JOURNAL_PHOTOS_DIR_NAME = 'journal_photos';
export const JOURNAL_PHOTO_MAX_WIDTH = 720;
export const JOURNAL_PHOTO_MAX_HEIGHT = 1280;
export const JOURNAL_PHOTO_JPEG_QUALITY = 0.6;
export const JOURNAL_PHOTO_MAX_BYTES = 150_000;
export const JOURNAL_PHOTO_FALLBACK_MAX_WIDTH = 540;
export const JOURNAL_PHOTO_FALLBACK_MAX_HEIGHT = 960;
export const JOURNAL_PHOTO_FALLBACK_JPEG_QUALITY = 0.42;

export type StoredJournalPhoto = {
  uri: string;
  sizeBytes: number;
  width: number;
  height: number;
};

function isTallAspect(width: number, height: number, maxW: number, maxH: number): boolean {
  return width > 0 && height > 0 && (height / width) * maxW > maxH;
}

function getFileSizeBytes(uri: string): number {
  const info = new File(uri).info();
  return info.exists && typeof info.size === 'number' ? info.size : 0;
}

function deleteTempQuietly(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Non-fatal temp cleanup
  }
}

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
 * Compresses any picked photo to 720px wide (or 1280px tall for tall images)
 * JPEG @ 0.60 quality, with a single 540px/960px @ 0.42 fallback if > 150 KB,
 * and moves it permanently into Paths.document/journal_photos/<entryId>.jpg.
 */
export async function processAndStoreJournalPhoto(
  sourceUri: string,
  entryId: string,
  sourceDims?: { width?: number; height?: number }
): Promise<StoredJournalPhoto> {
  const dir = ensureJournalPhotosDir();

  const initialResize =
    sourceDims?.width &&
    sourceDims?.height &&
    isTallAspect(
      sourceDims.width,
      sourceDims.height,
      JOURNAL_PHOTO_MAX_WIDTH,
      JOURNAL_PHOTO_MAX_HEIGHT
    )
      ? { height: JOURNAL_PHOTO_MAX_HEIGHT }
      : { width: JOURNAL_PHOTO_MAX_WIDTH };

  let manipulated = await manipulateAsync(
    sourceUri,
    [{ resize: initialResize }],
    { compress: JOURNAL_PHOTO_JPEG_QUALITY, format: SaveFormat.JPEG }
  );

  // Guard tall screenshots/panoramas when caller didn't pass source dimensions
  if (manipulated.height > JOURNAL_PHOTO_MAX_HEIGHT) {
    const prevUri = manipulated.uri;
    manipulated = await manipulateAsync(
      prevUri,
      [{ resize: { height: JOURNAL_PHOTO_MAX_HEIGHT } }],
      { compress: JOURNAL_PHOTO_JPEG_QUALITY, format: SaveFormat.JPEG }
    );
    deleteTempQuietly(prevUri);
  }

  // Single byte-cap fallback if JPEG still exceeds 150 KB
  if (getFileSizeBytes(manipulated.uri) > JOURNAL_PHOTO_MAX_BYTES) {
    const prevUri = manipulated.uri;
    const fallbackResize = isTallAspect(
      manipulated.width,
      manipulated.height,
      JOURNAL_PHOTO_FALLBACK_MAX_WIDTH,
      JOURNAL_PHOTO_FALLBACK_MAX_HEIGHT
    )
      ? { height: JOURNAL_PHOTO_FALLBACK_MAX_HEIGHT }
      : { width: JOURNAL_PHOTO_FALLBACK_MAX_WIDTH };

    manipulated = await manipulateAsync(
      prevUri,
      [{ resize: fallbackResize }],
      { compress: JOURNAL_PHOTO_FALLBACK_JPEG_QUALITY, format: SaveFormat.JPEG }
    );
    deleteTempQuietly(prevUri);
  }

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
    deleteTempQuietly(srcFile.uri);
  }

  const sizeBytes = getFileSizeBytes(destFile.uri);
  return {
    uri: destFile.uri,
    sizeBytes,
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

export function getExistingJournalPhotoUri(entryId: string): string | null {
  try {
    const safeId = entryId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const file = new File(ensureJournalPhotosDir(), `${safeId}.jpg`);
    return file.exists ? file.uri : null;
  } catch {
    return null;
  }
}

export function saveBase64JournalPhotoToLocal(base64: string, entryId: string): string {
  const dir = ensureJournalPhotosDir();
  const safeId = entryId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const file = new File(dir, `${safeId}.jpg`);
  if (file.exists) {
    file.delete();
  }
  file.create({ overwrite: true });
  file.write(base64, { encoding: 'base64' });
  return file.uri;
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
