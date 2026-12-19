export type MediaEntry = {
  key: string;
  label: string;
  durationSec: number;
  /**
   * Bundled asset module ID returned by require('../assets/audio/<key>.m4a').
   * Kept null until real .m4a recordings are dropped into assets/audio/ so Metro
   * compiles cleanly before final recording.
   */
  source: number | null;
};

/**
 * Every non-null audioKey referenced in data/*.json MUST have a matching entry here.
 * To attach a real recording later:
 *   source: require('../assets/audio/morning_warm_01.m4a'),
 */
export const MEDIA_REGISTRY: Record<string, MediaEntry> = {
  morning_warm_01: {
    key: 'morning_warm_01',
    label: 'Good morning, brave heart',
    durationSec: 28,
    source: null,
  },
  night_rest_01: {
    key: 'night_rest_01',
    label: 'Set the heavy stories down',
    durationSec: 36,
    source: null,
  },
  special_day1_01: {
    key: 'special_day1_01',
    label: 'Happy Day 1 voice note',
    durationSec: 52,
    source: null,
  },
  monthsary_01: {
    key: 'monthsary_01',
    label: '1st Monthsary voice note',
    durationSec: 64,
    source: null,
  },
  valentines_01: {
    key: 'valentines_01',
    label: "Valentine's Day voice note",
    durationSec: 58,
    source: null,
  },
  open_miss_me_01: {
    key: 'open_miss_me_01',
    label: 'Open when you miss me',
    durationSec: 42,
    source: null,
  },
  hold_hand_calm_01: {
    key: 'hold_hand_calm_01',
    label: 'Hold My Hand calming clip',
    durationSec: 45,
    source: null,
  },
  pretend_call_morning_01: {
    key: 'pretend_call_morning_01',
    label: 'Morning Walk With Me',
    durationSec: 80,
    source: null,
  },
  pretend_call_night_01: {
    key: 'pretend_call_night_01',
    label: 'Late-Night Wind Down',
    durationSec: 105,
    source: null,
  },
};

export function hasMediaKey(audioKey: string): boolean {
  return Object.prototype.hasOwnProperty.call(MEDIA_REGISTRY, audioKey);
}

export function getMediaEntry(audioKey: string | null | undefined): MediaEntry | null {
  if (!audioKey) return null;
  return hasMediaKey(audioKey) ? MEDIA_REGISTRY[audioKey] : null;
}
