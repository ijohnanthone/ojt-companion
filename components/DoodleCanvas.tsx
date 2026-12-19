import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Svg, { Polyline } from 'react-native-svg';
import { getCachedCanvas, upsertCanvasCache } from '../lib/db';
import { ROOM_PATHS, subscribeRtdb } from '../lib/firebase';
import {
  DoodlePacket,
  DoodleStroke,
  GentleSyncStatus,
  queueDoodlePacket,
  subscribeSyncState,
} from '../lib/outboxSync';
import { CARD_SHADOW, COLORS } from './theme';

export type DoodleCanvasProps = {
  author: 'me' | 'her';
};

const SWATCHES = ['#B5686C', '#4A3333', '#D48A8A', '#7D9B84', '#C88D55', '#8C6E8A'];
const WIDTH_OPTIONS = [
  { label: 'Fine', value: 3 },
  { label: 'Medium', value: 6 },
  { label: 'Bold', value: 11 },
];

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function strokesToPointsAttr(stroke: DoodleStroke, width: number, height: number): string {
  if (width <= 0 || height <= 0 || stroke.points.length === 0) return '';
  if (stroke.points.length === 1) {
    const p = stroke.points[0];
    const x = p.x * width;
    const y = p.y * height;
    return `${x.toFixed(1)},${y.toFixed(1)} ${(x + 0.5).toFixed(1)},${(y + 0.5).toFixed(1)}`;
  }
  return stroke.points
    .map((p) => `${(p.x * width).toFixed(1)},${(p.y * height).toFixed(1)}`)
    .join(' ');
}

function parseCachedStrokes(raw: string): DoodleStroke[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DoodleStroke[]) : [];
  } catch {
    return [];
  }
}

export function DoodleCanvas({ author }: DoodleCanvasProps) {
  const [strokes, setStrokes] = useState<DoodleStroke[]>([]);
  const [activeStroke, setActiveStroke] = useState<DoodleStroke | null>(null);
  const [selectedColor, setSelectedColor] = useState<string>(SWATCHES[0]);
  const [selectedWidth, setSelectedWidth] = useState<number>(WIDTH_OPTIONS[1].value);
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [syncStatus, setSyncStatus] = useState<GentleSyncStatus>('Saved safely on your phone');
  const [lastUpdatedMeta, setLastUpdatedMeta] = useState<string>('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const canvasSizeRef = useRef(canvasSize);
  const colorRef = useRef(selectedColor);
  const widthRef = useRef(selectedWidth);
  const activeStrokeRef = useRef<DoodleStroke | null>(null);
  const lastRemoteTsRef = useRef<number>(0);

  canvasSizeRef.current = canvasSize;
  colorRef.current = selectedColor;
  widthRef.current = selectedWidth;

  useEffect(() => {
    let mounted = true;

    getCachedCanvas('latest')
      .then((row) => {
        if (!mounted || !row) return;
        const parsed = parseCachedStrokes(row.strokes_json);
        lastRemoteTsRef.current = Math.max(lastRemoteTsRef.current, row.updated_at || 0);
        setStrokes(parsed);
        setLastUpdatedMeta(
          row.author === author ? 'Your last saved doodle' : `From ${row.author === 'me' ? 'him' : 'her'}`
        );
      })
      .catch(() => {
        // Ignore cache read error
      });

    const unsubSync = subscribeSyncState((snap) => {
      if (mounted) setSyncStatus(snap.status);
    });

    const unsubRtdb = subscribeRtdb<DoodlePacket>(ROOM_PATHS.canvasLatest, (packet) => {
      if (!mounted || !packet || !Array.isArray(packet.strokes)) return;
      if (packet.updatedAt && packet.updatedAt < lastRemoteTsRef.current) return;
      lastRemoteTsRef.current = packet.updatedAt ?? Date.now();
      setStrokes(packet.strokes);
      setLastUpdatedMeta(
        packet.author === author
          ? 'Your latest shared doodle'
          : `New doodle from ${packet.author === 'me' ? 'him' : 'her'}`
      );
      void upsertCanvasCache({
        id: 'latest',
        strokesJson: JSON.stringify(packet.strokes),
        author: packet.author ?? 'me',
        updatedAt: packet.updatedAt ?? Date.now(),
      });
    });

    return () => {
      mounted = false;
      unsubSync();
      unsubRtdb();
    };
  }, [author]);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0) {
      setCanvasSize({ width, height });
    }
  }, []);

  const panGesture = usePanGesture({
    minDistance: 0,
    disableReanimated: true,
    runOnJS: true,
    onBegin: (event) => {
      const { width, height } = canvasSizeRef.current;
      if (width <= 0 || height <= 0) return;
      const point = {
        x: clamp01(event.x / width),
        y: clamp01(event.y / height),
      };
      const stroke: DoodleStroke = {
        color: colorRef.current,
        width: widthRef.current,
        points: [point],
      };
      activeStrokeRef.current = stroke;
      setActiveStroke(stroke);
      setFeedback(null);
    },
    onUpdate: (event) => {
      const { width, height } = canvasSizeRef.current;
      const current = activeStrokeRef.current;
      if (width <= 0 || height <= 0 || !current) return;
      const nx = clamp01(event.x / width);
      const ny = clamp01(event.y / height);
      const last = current.points[current.points.length - 1];
      if (last && Math.hypot(nx - last.x, ny - last.y) < 0.004) return;
      const updated: DoodleStroke = {
        ...current,
        points: [...current.points, { x: nx, y: ny }],
      };
      activeStrokeRef.current = updated;
      setActiveStroke(updated);
    },
    onFinalize: () => {
      const finished = activeStrokeRef.current;
      activeStrokeRef.current = null;
      setActiveStroke(null);
      if (finished && finished.points.length > 0) {
        setStrokes((prev) => [...prev, finished]);
      }
    },
  });

  const handleUndo = useCallback(() => {
    void Haptics.selectionAsync();
    setStrokes((prev) => prev.slice(0, -1));
    setFeedback(null);
  }, []);

  const handleClear = useCallback(() => {
    void Haptics.selectionAsync();
    activeStrokeRef.current = null;
    setActiveStroke(null);
    setStrokes([]);
    setFeedback(null);
  }, []);

  const handleSend = useCallback(async () => {
    if (sending) return;
    setSending(true);
    try {
      const now = Date.now();
      lastRemoteTsRef.current = now;
      const packet: DoodlePacket = {
        id: `doodle_${now}_${Math.random().toString(36).slice(2, 7)}`,
        author,
        strokes,
        updatedAt: now,
      };
      await queueDoodlePacket(packet);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setLastUpdatedMeta('Saved to send');
      setFeedback('Doodle saved safely and queued to share.');
    } catch {
      setFeedback('Could not save doodle right now.');
    } finally {
      setSending(false);
    }
  }, [author, sending, strokes]);

  const renderedStrokes = useMemo(() => {
    const all = activeStroke ? [...strokes, activeStroke] : strokes;
    return all;
  }, [activeStroke, strokes]);

  const statusTone =
    syncStatus === 'Delivered'
      ? COLORS.sage
      : syncStatus === 'Sending quietly...'
        ? COLORS.amber
        : COLORS.roseDark;

  return (
    <View style={styles.container}>
      <View style={styles.statusRow}>
        <View style={[styles.statusPill, { borderColor: COLORS.border }]}>
          <View style={[styles.statusDot, { backgroundColor: statusTone }]} />
          <Text style={styles.statusText}>{syncStatus}</Text>
        </View>
        {lastUpdatedMeta ? (
          <Text style={styles.metaText} numberOfLines={1}>
            {lastUpdatedMeta}
          </Text>
        ) : null}
      </View>

      <GestureDetector gesture={panGesture}>
        <View style={[styles.canvasCard, CARD_SHADOW]} onLayout={handleLayout}>
          {canvasSize.width > 0 && canvasSize.height > 0 ? (
            <Svg width={canvasSize.width} height={canvasSize.height}>
              {renderedStrokes.map((stroke, idx) => (
                <Polyline
                  key={`stroke-${idx}`}
                  points={strokesToPointsAttr(stroke, canvasSize.width, canvasSize.height)}
                  fill="none"
                  stroke={stroke.color}
                  strokeWidth={stroke.width}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}
            </Svg>
          ) : null}
          {renderedStrokes.length === 0 ? (
            <View style={styles.emptyHint} pointerEvents="none">
              <Text style={styles.emptyHintTitle}>Leave a little drawing</Text>
              <Text style={styles.emptyHintSub}>
                Works offline too — saved safely on your phone
              </Text>
            </View>
          ) : null}
        </View>
      </GestureDetector>

      <View style={styles.controlsCard}>
        <View style={styles.controlGroup}>
          <Text style={styles.controlLabel}>Ink</Text>
          <View style={styles.swatchRow}>
            {SWATCHES.map((swatch) => {
              const selected = swatch === selectedColor;
              return (
                <Pressable
                  key={swatch}
                  onPress={() => setSelectedColor(swatch)}
                  style={[
                    styles.swatch,
                    { backgroundColor: swatch },
                    selected && styles.swatchSelected,
                  ]}
                  accessibilityLabel={`Color ${swatch}`}
                />
              );
            })}
          </View>
        </View>

        <View style={styles.controlGroup}>
          <Text style={styles.controlLabel}>Brush</Text>
          <View style={styles.widthRow}>
            {WIDTH_OPTIONS.map((opt) => {
              const active = opt.value === selectedWidth;
              return (
                <Pressable
                  key={opt.label}
                  onPress={() => setSelectedWidth(opt.value)}
                  style={[styles.widthPill, active && styles.widthPillActive]}
                >
                  <View
                    style={[
                      styles.widthDot,
                      {
                        width: opt.value + 4,
                        height: opt.value + 4,
                        backgroundColor: active ? COLORS.surface : COLORS.text,
                      },
                    ]}
                  />
                  <Text style={[styles.widthText, active && styles.widthTextActive]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.actionRow}>
          <Pressable
            onPress={handleUndo}
            disabled={strokes.length === 0}
            style={({ pressed }) => [
              styles.secondaryBtn,
              strokes.length === 0 && styles.btnDisabled,
              pressed && styles.btnPressed,
            ]}
          >
            <Text style={styles.secondaryBtnText}>Undo</Text>
          </Pressable>

          <Pressable
            onPress={handleClear}
            disabled={strokes.length === 0 && !activeStroke}
            style={({ pressed }) => [
              styles.secondaryBtn,
              strokes.length === 0 && !activeStroke && styles.btnDisabled,
              pressed && styles.btnPressed,
            ]}
          >
            <Text style={styles.secondaryBtnText}>Clear</Text>
          </Pressable>

          <Pressable
            onPress={() => {
              void handleSend();
            }}
            disabled={sending}
            style={({ pressed }) => [
              styles.primaryBtn,
              sending && styles.btnDisabled,
              pressed && styles.btnPressed,
            ]}
          >
            <Text style={styles.primaryBtnText}>{sending ? 'Saving...' : 'Send Doodle'}</Text>
          </Pressable>
        </View>

        {feedback ? <Text style={styles.feedbackText}>{feedback}</Text> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    gap: 12,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  statusText: {
    fontSize: 12,
    color: COLORS.textMuted,
    fontWeight: '500',
  },
  metaText: {
    fontSize: 12,
    color: COLORS.textMuted,
    flexShrink: 1,
  },
  canvasCard: {
    flex: 1,
    minHeight: 280,
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    overflow: 'hidden',
  },
  emptyHint: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  emptyHintTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: COLORS.rose,
    marginBottom: 4,
  },
  emptyHintSub: {
    fontSize: 13,
    color: COLORS.textMuted,
    textAlign: 'center',
  },
  controlsCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 12,
  },
  controlGroup: {
    gap: 6,
  },
  controlLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  swatchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  swatch: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  swatchSelected: {
    borderColor: COLORS.text,
    transform: [{ scale: 1.1 }],
  },
  widthRow: {
    flexDirection: 'row',
    gap: 8,
  },
  widthPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.blush,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  widthPillActive: {
    backgroundColor: COLORS.roseDark,
    borderColor: COLORS.roseDark,
  },
  widthDot: {
    borderRadius: 999,
  },
  widthText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.text,
  },
  widthTextActive: {
    color: COLORS.surface,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  secondaryBtn: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.text,
  },
  primaryBtn: {
    flex: 1,
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: COLORS.roseDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.surface,
  },
  btnDisabled: {
    opacity: 0.45,
  },
  btnPressed: {
    opacity: 0.85,
  },
  feedbackText: {
    fontSize: 12,
    color: COLORS.sage,
    textAlign: 'center',
    fontWeight: '500',
  },
});
