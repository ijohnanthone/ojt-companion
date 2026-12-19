import { Platform, ViewStyle } from 'react-native';

export const COLORS = {
  bg: '#FFF8F5',
  surface: '#FFFFFF',
  blush: '#FCECEB',
  border: '#F2D5D3',
  rose: '#D48A8A',
  roseDark: '#B5686C',
  text: '#4A3333',
  textMuted: '#8A6C6C',
  sage: '#7D9B84',
  amber: '#C88D55',
} as const;

export const USER_ROLE_KEY = 'user_role';
export const ME_PIN = process.env.EXPO_PUBLIC_ME_PIN?.trim() || '1234';
export const HER_PIN = process.env.EXPO_PUBLIC_HER_PIN?.trim() || '0107';

export const CARD_SHADOW: ViewStyle = Platform.select({
  ios: {
    shadowColor: '#B5686C',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
  },
  android: {
    elevation: 2,
  },
  default: {},
}) as ViewStyle;

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatTimestamp(ts: number | null | undefined): string {
  if (!ts) return 'None';
  try {
    const d = new Date(ts);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return String(ts);
  }
}

export function formatShortDate(ts: number): string {
  try {
    const d = new Date(ts);
    return d.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}
