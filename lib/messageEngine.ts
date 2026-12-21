import dailyDeckRaw from '../data/dailyDeck.json';
import moodDeckRaw from '../data/moodDeck.json';
import openWhenRaw from '../data/openWhen.json';
import specialDatesRaw from '../data/specialDates.json';
import voiceClipsRaw from '../data/voiceClips.json';
import {
  clearUsedCards,
  getCachedLiveNote,
  getDailyLock,
  getSetting,
  getUsedCardIds,
  markCardUsed,
  saveDailyLock,
} from './db';

export type SlotType = 'morning' | 'lunch' | 'end_of_day' | 'night';
export type MoodCategory = 'miss_you' | 'heavy_shift' | 'exhausted' | 'need_a_smile';
export type MessageSource = 'live' | 'special' | 'deck' | 'open_when' | 'mood';

export type DailyDeckCard = {
  id: string;
  slot: SlotType;
  title: string;
  body: string;
  audioKey: string | null;
  tag: string;
};

export type SpecialDateCard = {
  id: string;
  mmdd: string;
  slot: SlotType;
  occasion: string;
  title: string;
  body: string;
  audioKey: string | null;
};

export type OpenWhenCard = {
  id: string;
  label: string;
  title: string;
  body: string;
  audioKey: string | null;
  accentColor: string;
};

export type MoodCard = {
  id: string;
  mood: MoodCategory;
  title: string;
  body: string;
  audioKey: string | null;
};

export type VoiceClipMeta = {
  id: string;
  kind: 'hold_hand' | 'pretend_call';
  title: string;
  subtitle: string;
  durationLabel: string;
  audioKey: string;
};

export type ResolvedMessage = {
  id: string;
  dateKey: string;
  slot: SlotType | null;
  source: MessageSource;
  title: string;
  body: string;
  audioKey: string | null;
  photoBase64?: string | null;
  voiceUri?: string | null;
  badgeLabel: string;
};

const dailyDeck = dailyDeckRaw as DailyDeckCard[];
const specialDates = specialDatesRaw as SpecialDateCard[];
const openWhenCards = openWhenRaw as OpenWhenCard[];
const moodDeck = moodDeckRaw as MoodCard[];
const voiceClips = voiceClipsRaw as VoiceClipMeta[];

export const SLOTS: SlotType[] = ['morning', 'lunch', 'end_of_day', 'night'];

export const SLOT_TIMES: Record<SlotType, string> = {
  morning: '06:30',
  lunch: '12:00',
  end_of_day: '17:30',
  night: '20:30',
};

export const SLOT_LABELS: Record<SlotType, string> = {
  morning: 'Morning · 6:30 AM',
  lunch: 'Lunch · 12:00 PM',
  end_of_day: 'End of Day · 5:30 PM',
  night: 'Night · 8:30 PM',
};

export const OJT_START_DATE = '2027-01-07';
export const OJT_END_DATE = '2027-04-07';
export const DEV_DATE_OVERRIDE_KEY = 'dev_date_override';

export function isDailyMessagesActive(dateKey: string): boolean {
  return dateKey >= OJT_START_DATE;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Formats a Date into local YYYY-MM-DD (never UTC).
 */
export function formatLocalDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/**
 * Parses local YYYY-MM-DD + HH:mm into a local Date instance (never UTC Z).
 */
export function parseLocalDateTime(dateKey: string, hhmm: string): Date {
  const [yStr, mStr, dStr] = dateKey.split('-');
  const [hStr, minStr] = hhmm.split(':');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const hour = Number(hStr);
  const minute = Number(minStr);
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

/**
 * Adds integer days to a local YYYY-MM-DD key using local calendar arithmetic.
 */
export function addDaysToDateKey(dateKey: string, days: number): string {
  const dt = parseLocalDateTime(dateKey, '12:00');
  dt.setDate(dt.getDate() + days);
  return formatLocalDateKey(dt);
}

export async function getEffectiveTodayKey(): Promise<string> {
  const override = await getSetting(DEV_DATE_OVERRIDE_KEY);
  if (override && /^\d{4}-\d{2}-\d{2}$/.test(override.trim())) {
    return override.trim();
  }
  return formatLocalDateKey(new Date());
}

export function getOjtProgress(dateKey: string): {
  dayNumber: number;
  totalDays: number;
  daysLeft: number;
  phase: 'before' | 'active' | 'after';
} {
  const msPerDay = 86400000;
  const start = parseLocalDateTime(OJT_START_DATE, '00:00').getTime();
  const end = parseLocalDateTime(OJT_END_DATE, '00:00').getTime();
  const cur = parseLocalDateTime(dateKey, '00:00').getTime();
  const totalDays = Math.round((end - start) / msPerDay) + 1;

  if (cur < start) {
    const daysLeft = Math.round((start - cur) / msPerDay);
    return { dayNumber: 0, totalDays, daysLeft, phase: 'before' };
  }
  if (cur > end) {
    return { dayNumber: totalDays, totalDays, daysLeft: 0, phase: 'after' };
  }
  const dayNumber = Math.round((cur - start) / msPerDay) + 1;
  const daysLeft = Math.max(0, totalDays - dayNumber);
  return { dayNumber, totalDays, daysLeft, phase: 'active' };
}

function deterministicHash(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
}

/**
 * Priority order:
 * 1) Live note override cached from Firebase
 * 2) Pinned special dates (MM-DD)
 * 3) Non-repeating card deck locked per (dateKey, slot) in SQLite
 */
export async function resolveDailyMessage(
  dateKey: string,
  slot: SlotType
): Promise<ResolvedMessage> {
  // 1) Live / scheduled note override
  const live = await getCachedLiveNote(dateKey, slot);
  if (live) {
    return {
      id: `live:${dateKey}:${slot}`,
      dateKey,
      slot,
      source: 'live',
      title: live.title,
      body: live.body,
      audioKey: live.audio_key,
      photoBase64: live.photo_base64 ?? null,
      voiceUri: live.voice_uri ?? null,
      badgeLabel: 'Live Note',
    };
  }

  // 2) Pinned special date
  const mmdd = dateKey.slice(5);
  const special = specialDates.find((c) => c.mmdd === mmdd && c.slot === slot);
  if (special) {
    return {
      id: special.id,
      dateKey,
      slot,
      source: 'special',
      title: special.title,
      body: special.body,
      audioKey: special.audioKey,
      badgeLabel: special.occasion,
    };
  }

  // 3) Locked card for (dateKey, slot) — self-heal if a prior lock mismatched slot
  const existingLock = await getDailyLock(dateKey, slot);
  if (existingLock) {
    const lockedCard = dailyDeck.find((c) => c.id === existingLock.card_id);
    if (lockedCard && lockedCard.slot === slot) {
      return {
        id: lockedCard.id,
        dateKey,
        slot,
        source: 'deck',
        title: lockedCard.title,
        body: lockedCard.body,
        audioKey: lockedCard.audioKey,
        badgeLabel: SLOT_LABELS[slot],
      };
    }
  }

  // 4) Draw next unused card for this slot and lock it in SQLite (dynamic pool.length, no back-to-back repeat across cycles)
  const slotCards = dailyDeck.filter((c) => c.slot === slot);
  const pool = slotCards.length > 0 ? slotCards : dailyDeck;
  const usedIds = new Set(await getUsedCardIds(`daily_${slot}`));
  const unused = pool.filter((c) => !usedIds.has(c.id));
  let chosen: DailyDeckCard;

  if (unused.length > 0) {
    chosen = unused[deterministicHash(`${dateKey}:${slot}`) % unused.length];
  } else {
    const prevLock = await getDailyLock(addDaysToDateKey(dateKey, -1), slot);
    await clearUsedCards(`daily_${slot}`);
    const candidates =
      pool.length > 1 && prevLock
        ? pool.filter((c) => c.id !== prevLock.card_id)
        : pool;
    chosen = candidates[deterministicHash(`${dateKey}:${slot}`) % candidates.length];
  }

  await saveDailyLock(dateKey, slot, chosen.id, 'deck');
  await markCardUsed(chosen.id, `daily_${slot}`, dateKey, slot);

  return {
    id: chosen.id,
    dateKey,
    slot,
    source: 'deck',
    title: chosen.title,
    body: chosen.body,
    audioKey: chosen.audioKey,
    badgeLabel: SLOT_LABELS[slot],
  };
}

export async function getDayMessages(
  dateKey: string
): Promise<Record<SlotType, ResolvedMessage | null>> {
  if (!isDailyMessagesActive(dateKey)) {
    const resolvePreStart = async (slot: SlotType): Promise<ResolvedMessage | null> => {
      const live = await getCachedLiveNote(dateKey, slot);
      if (!live) return null;
      return {
        id: `live:${dateKey}:${slot}`,
        dateKey,
        slot,
        source: 'live',
        title: live.title,
        body: live.body,
        audioKey: live.audio_key,
        photoBase64: live.photo_base64 ?? null,
        voiceUri: live.voice_uri ?? null,
        badgeLabel: 'Live Note',
      };
    };

    const [morning, lunch, end_of_day, night] = await Promise.all([
      resolvePreStart('morning'),
      resolvePreStart('lunch'),
      resolvePreStart('end_of_day'),
      resolvePreStart('night'),
    ]);
    return { morning, lunch, end_of_day, night };
  }

  const [morning, lunch, end_of_day, night] = await Promise.all([
    resolveDailyMessage(dateKey, 'morning'),
    resolveDailyMessage(dateKey, 'lunch'),
    resolveDailyMessage(dateKey, 'end_of_day'),
    resolveDailyMessage(dateKey, 'night'),
  ]);
  return { morning, lunch, end_of_day, night };
}

export async function getMessageById(id: string): Promise<ResolvedMessage | null> {
  const decoded = decodeURIComponent(id);

  // Format: live:YYYY-MM-DD:slot
  if (decoded.startsWith('live:')) {
    const [, dateKey, slotRaw] = decoded.split(':');
    const slot = slotRaw as SlotType;
    if (dateKey && SLOTS.includes(slot)) {
      const live = await getCachedLiveNote(dateKey, slot);
      if (live) {
        return {
          id: decoded,
          dateKey,
          slot,
          source: 'live',
          title: live.title,
          body: live.body,
          audioKey: live.audio_key,
          photoBase64: live.photo_base64 ?? null,
          voiceUri: live.voice_uri ?? null,
          badgeLabel: 'Live Note',
        };
      }
      return await resolveDailyMessage(dateKey, slot);
    }
  }

  // Format: daily:YYYY-MM-DD:slot
  if (decoded.startsWith('daily:')) {
    const [, dateKey, slotRaw] = decoded.split(':');
    const slot = slotRaw as SlotType;
    if (dateKey && SLOTS.includes(slot)) {
      return await resolveDailyMessage(dateKey, slot);
    }
  }

  const special = specialDates.find((c) => c.id === decoded);
  if (special) {
    return {
      id: special.id,
      dateKey: `${OJT_START_DATE.slice(0, 4)}-${special.mmdd}`,
      slot: special.slot,
      source: 'special',
      title: special.title,
      body: special.body,
      audioKey: special.audioKey,
      badgeLabel: special.occasion,
    };
  }

  const deckCard = dailyDeck.find((c) => c.id === decoded);
  if (deckCard) {
    const todayKey = await getEffectiveTodayKey();
    return {
      id: deckCard.id,
      dateKey: todayKey,
      slot: deckCard.slot,
      source: 'deck',
      title: deckCard.title,
      body: deckCard.body,
      audioKey: deckCard.audioKey,
      badgeLabel: SLOT_LABELS[deckCard.slot],
    };
  }

  const openCard = openWhenCards.find((c) => c.id === decoded);
  if (openCard) {
    const todayKey = await getEffectiveTodayKey();
    return {
      id: openCard.id,
      dateKey: todayKey,
      slot: null,
      source: 'open_when',
      title: openCard.title,
      body: openCard.body,
      audioKey: openCard.audioKey,
      badgeLabel: openCard.label,
    };
  }

  const moodCard = moodDeck.find((c) => c.id === decoded);
  if (moodCard) {
    const todayKey = await getEffectiveTodayKey();
    return {
      id: moodCard.id,
      dateKey: todayKey,
      slot: null,
      source: 'mood',
      title: moodCard.title,
      body: moodCard.body,
      audioKey: moodCard.audioKey,
      badgeLabel: moodCard.mood.replace(/_/g, ' '),
    };
  }

  return null;
}

export async function drawMoodComfortCard(
  mood: MoodCategory,
  dateKey?: string
): Promise<MoodCard> {
  const effectiveDate = dateKey ?? (await getEffectiveTodayKey());
  const deckType = `mood_${mood}`;
  const cards = moodDeck.filter((c) => c.mood === mood);
  const usedIds = new Set(await getUsedCardIds(deckType));

  let next = cards.find((c) => !usedIds.has(c.id));
  if (!next) {
    await clearUsedCards(deckType);
    next = cards[0];
  }
  await markCardUsed(next.id, deckType, effectiveDate, null);
  return next;
}

export function getOpenWhenCards(): OpenWhenCard[] {
  return openWhenCards;
}

export function getVoiceClips(): VoiceClipMeta[] {
  return voiceClips;
}

export function getDeckSummary(): {
  dailyCount: number;
  specialCount: number;
  openWhenCount: number;
  moodCount: number;
  voiceCount: number;
} {
  return {
    dailyCount: dailyDeck.length,
    specialCount: specialDates.length,
    openWhenCount: openWhenCards.length,
    moodCount: moodDeck.length,
    voiceCount: voiceClips.length,
  };
}
