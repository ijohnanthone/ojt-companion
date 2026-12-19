import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Svg, { Path } from 'react-native-svg';
import { getCachedCanvas, upsertCanvasCache } from '../lib/db';
import { ROOM_PATHS, subscribeRtdb } from '../lib/firebase';
import {
  DoodlePacket,
  DoodleStickerItem,
  DoodleStroke,
  DoodleTextItem,
  GentleSyncStatus,
  queueDoodlePacket,
  subscribeSyncState,
} from '../lib/outboxSync';
import { CARD_SHADOW, COLORS } from './theme';

export type DoodleCanvasProps = {
  author: 'me' | 'her';
};

type HistoryEntry =
  | { kind: 'stroke' }
  | { kind: 'text'; id: string }
  | { kind: 'sticker'; id: string };

type DragTarget =
  | { kind: 'text'; id: string }
  | { kind: 'sticker'; id: string };

const SWATCHES = ['#B5686C', '#4A3333', '#D48A8A', '#7D9B84', '#C88D55', '#8C6E8A'];
const WIDTH_OPTIONS = [
  { label: 'Fine', value: 3 },
  { label: 'Medium', value: 6 },
  { label: 'Bold', value: 11 },
];
const STICKERS = ['♡', '✨', '🌸', '⭐', '🫂'];

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function makeItemId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Quadratic Bézier midpoint smoothing so finger strokes look smooth instead of jagged.
 */
function strokeToSmoothPath(stroke: DoodleStroke, width: number, height: number): string {
  const pts = stroke.points;
  if (width <= 0 || height <= 0 || pts.length === 0) return '';

  const px = (i: number) => pts[i].x * width;
  const py = (i: number) => pts[i].y * height;

  if (pts.length === 1) {
    const x = px(0);
    const y = py(0);
    return `M ${x.toFixed(1)} ${y.toFixed(1)} L ${(x + 0.5).toFixed(1)} ${(y + 0.5).toFixed(1)}`;
  }

  if (pts.length === 2) {
    return `M ${px(0).toFixed(1)} ${py(0).toFixed(1)} L ${px(1).toFixed(1)} ${py(1).toFixed(1)}`;
  }

  let d = `M ${px(0).toFixed(1)} ${py(0).toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const cx = px(i);
    const cy = py(i);
    const mx = (cx + px(i + 1)) / 2;
    const my = (cy + py(i + 1)) / 2;
    d += ` Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  const last = pts.length - 1;
  d += ` L ${px(last).toFixed(1)} ${py(last).toFixed(1)}`;
  return d;
}

function parseCachedCanvas(raw: string): {
  strokes: DoodleStroke[];
  texts: DoodleTextItem[];
  stickers: DoodleStickerItem[];
} {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      // Backward compatibility with legacy stroke-only cache
      return { strokes: parsed as DoodleStroke[], texts: [], stickers: [] };
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Partial<DoodlePacket>;
      return {
        strokes: Array.isArray(obj.strokes) ? obj.strokes : [],
        texts: Array.isArray(obj.texts) ? obj.texts : [],
        stickers: Array.isArray(obj.stickers) ? obj.stickers : [],
      };
    }
    return { strokes: [], texts: [], stickers: [] };
  } catch {
    return { strokes: [], texts: [], stickers: [] };
  }
}

export function DoodleCanvas({ author }: DoodleCanvasProps) {
  const [strokes, setStrokes] = useState<DoodleStroke[]>([]);
  const [texts, setTexts] = useState<DoodleTextItem[]>([]);
  const [stickers, setStickers] = useState<DoodleStickerItem[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [activeStroke, setActiveStroke] = useState<DoodleStroke | null>(null);
  const [selectedColor, setSelectedColor] = useState<string>(SWATCHES[0]);
  const [selectedWidth, setSelectedWidth] = useState<number>(WIDTH_OPTIONS[1].value);
  const [textMode, setTextMode] = useState(false);
  const [draftText, setDraftText] = useState('');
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
  const dragTargetRef = useRef<DragTarget | null>(null);
  const textsRef = useRef<DoodleTextItem[]>(texts);
  const stickersRef = useRef<DoodleStickerItem[]>(stickers);
  const lastRemoteTsRef = useRef<number>(0);

  canvasSizeRef.current = canvasSize;
  colorRef.current = selectedColor;
  widthRef.current = selectedWidth;
  textsRef.current = texts;
  stickersRef.current = stickers;

  useEffect(() => {
    let mounted = true;

    getCachedCanvas('latest')
      .then((row) => {
        if (!mounted || !row) return;
        const parsed = parseCachedCanvas(row.strokes_json);
        lastRemoteTsRef.current = Math.max(lastRemoteTsRef.current, row.updated_at || 0);
        setStrokes(parsed.strokes);
        setTexts(parsed.texts);
        setStickers(parsed.stickers);
        setHistory([
          ...parsed.strokes.map(() => ({ kind: 'stroke' as const })),
          ...parsed.texts.map((t) => ({ kind: 'text' as const, id: t.id })),
          ...parsed.stickers.map((s) => ({ kind: 'sticker' as const, id: s.id })),
        ]);
        setLastUpdatedMeta(
          row.author === author
            ? 'Your last saved doodle'
            : `From ${row.author === 'me' ? 'him' : 'her'}`
        );
      })
      .catch(() => {
        // Ignore cache read error
      });

    const unsubSync = subscribeSyncState((snap) => {
      if (mounted) setSyncStatus(snap.status);
    });

    const unsubRtdb = subscribeRtdb<DoodlePacket>(ROOM_PATHS.canvasLatest, (packet) => {
      if (!mounted || !packet) return;
      const nextStrokes = Array.isArray(packet.strokes) ? packet.strokes : [];
      const nextTexts = Array.isArray(packet.texts) ? packet.texts : [];
      const nextStickers = Array.isArray(packet.stickers) ? packet.stickers : [];
      if (nextStrokes.length === 0 && nextTexts.length === 0 && nextStickers.length === 0) {
        return;
      }
      if (packet.updatedAt && packet.updatedAt < lastRemoteTsRef.current) return;
      lastRemoteTsRef.current = packet.updatedAt ?? Date.now();
      setStrokes(nextStrokes);
      setTexts(nextTexts);
      setStickers(nextStickers);
      setHistory([
        ...nextStrokes.map(() => ({ kind: 'stroke' as const })),
        ...nextTexts.map((t) => ({ kind: 'text' as const, id: t.id })),
        ...nextStickers.map((s) => ({ kind: 'sticker' as const, id: s.id })),
      ]);
      setLastUpdatedMeta(
        packet.author === author
          ? 'Your latest shared doodle'
          : `New doodle from ${packet.author === 'me' ? 'him' : 'her'}`
      );
      void upsertCanvasCache({
        id: 'latest',
        strokesJson: JSON.stringify({
          strokes: nextStrokes,
          texts: nextTexts,
          stickers: nextStickers,
        }),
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
      const nx = clamp01(event.x / width);
      const ny = clamp01(event.y / height);

      // Hit-test stickers first (topmost)
      for (let i = stickersRef.current.length - 1; i >= 0; i -= 1) {
        const st = stickersRef.current[i];
        if (Math.abs(nx - st.x) < 0.08 && Math.abs(ny - st.y) < 0.08) {
          dragTargetRef.current = { kind: 'sticker', id: st.id };
          activeStrokeRef.current = null;
          setFeedback(null);
          return;
        }
      }

      // Hit-test text labels
      for (let i = textsRef.current.length - 1; i >= 0; i -= 1) {
        const item = textsRef.current[i];
        if (Math.abs(nx - item.x) < 0.16 && Math.abs(ny - item.y) < 0.07) {
          dragTargetRef.current = { kind: 'text', id: item.id };
          activeStrokeRef.current = null;
          setFeedback(null);
          return;
        }
      }

      dragTargetRef.current = null;
      const stroke: DoodleStroke = {
        color: colorRef.current,
        width: widthRef.current,
        points: [{ x: nx, y: ny }],
      };
      activeStrokeRef.current = stroke;
      setActiveStroke(stroke);
      setFeedback(null);
    },
    onUpdate: (event) => {
      const { width, height } = canvasSizeRef.current;
      if (width <= 0 || height <= 0) return;
      const nx = clamp01(event.x / width);
      const ny = clamp01(event.y / height);

      const dragging = dragTargetRef.current;
      if (dragging) {
        if (dragging.kind === 'sticker') {
          setStickers((prev) =>
            prev.map((s) => (s.id === dragging.id ? { ...s, x: nx, y: ny } : s))
          );
        } else {
          setTexts((prev) =>
            prev.map((t) => (t.id === dragging.id ? { ...t, x: nx, y: ny } : t))
          );
        }
        return;
      }

      const current = activeStrokeRef.current;
      if (!current) return;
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
      if (dragTargetRef.current) {
        dragTargetRef.current = null;
        return;
      }
      const finished = activeStrokeRef.current;
      activeStrokeRef.current = null;
      setActiveStroke(null);
      if (finished && finished.points.length > 0) {
        setStrokes((prev) => [...prev, finished]);
        setHistory((prev) => [...prev, { kind: 'stroke' }]);
      }
    },
  });

  const handleAddText = useCallback(() => {
    const clean = draftText.trim();
    if (!clean) {
      setTextMode(false);
      return;
    }
    const offset = (texts.length % 4) * 0.05;
    const item: DoodleTextItem = {
      id: makeItemId('txt'),
      text: clean,
      color: selectedColor,
      x: clamp01(0.5),
      y: clamp01(0.35 + offset),
      fontSize: 18,
    };
    void Haptics.selectionAsync();
    setTexts((prev) => [...prev, item]);
    setHistory((prev) => [...prev, { kind: 'text', id: item.id }]);
    setDraftText('');
    setTextMode(false);
    setFeedback('Drag the text anywhere on the canvas.');
  }, [draftText, selectedColor, texts.length]);

  const handleStampSticker = useCallback(
    (emoji: string) => {
      const idx = stickers.length;
      const item: DoodleStickerItem = {
        id: makeItemId('stk'),
        emoji,
        x: clamp01(0.28 + (idx % 5) * 0.11),
        y: clamp01(0.24 + (Math.floor(idx / 5) % 4) * 0.14),
        scale: 1,
      };
      void Haptics.selectionAsync();
      setStickers((prev) => [...prev, item]);
      setHistory((prev) => [...prev, { kind: 'sticker', id: item.id }]);
      setFeedback('Drag the sticker anywhere on the canvas.');
    },
    [stickers.length]
  );

  const handleUndo = useCallback(() => {
    void Haptics.selectionAsync();
    setHistory((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      if (last.kind === 'stroke') {
        setStrokes((s) => s.slice(0, -1));
      } else if (last.kind === 'text') {
        setTexts((t) => t.filter((item) => item.id !== last.id));
      } else {
        setStickers((st) => st.filter((item) => item.id !== last.id));
      }
      return prev.slice(0, -1);
    });
    setFeedback(null);
  }, []);

  const handleClear = useCallback(() => {
    void Haptics.selectionAsync();
    activeStrokeRef.current = null;
    dragTargetRef.current = null;
    setActiveStroke(null);
    setStrokes([]);
    setTexts([]);
    setStickers([]);
    setHistory([]);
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
        texts,
        stickers,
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
  }, [author, sending, stickers, strokes, texts]);

  const renderedStrokes = useMemo(() => {
    return activeStroke ? [...strokes, activeStroke] : strokes;
  }, [activeStroke, strokes]);

  const hasContent =
    renderedStrokes.length > 0 || texts.length > 0 || stickers.length > 0;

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
            <>
              <Svg width={canvasSize.width} height={canvasSize.height}>
                {renderedStrokes.map((stroke, idx) => (
                  <Path
                    key={`stroke-${idx}`}
                    d={strokeToSmoothPath(stroke, canvasSize.width, canvasSize.height)}
                    fill="none"
                    stroke={stroke.color}
                    strokeWidth={stroke.width}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ))}
              </Svg>

              {texts.map((item) => (
                <View
                  key={item.id}
                  pointerEvents="none"
                  style={[
                    styles.textOverlay,
                    {
                      left: Math.max(8, item.x * canvasSize.width - 70),
                      top: Math.max(8, item.y * canvasSize.height - 16),
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.textOverlayLabel,
                      { color: item.color, fontSize: item.fontSize ?? 18 },
                    ]}
                  >
                    {item.text}
                  </Text>
                </View>
              ))}

              {stickers.map((item) => (
                <View
                  key={item.id}
                  pointerEvents="none"
                  style={[
                    styles.stickerOverlay,
                    {
                      left: Math.max(4, item.x * canvasSize.width - 18),
                      top: Math.max(4, item.y * canvasSize.height - 18),
                    },
                  ]}
                >
                  <Text style={styles.stickerEmoji}>{item.emoji}</Text>
                </View>
              ))}
            </>
          ) : null}
          {!hasContent ? (
            <View style={styles.emptyHint} pointerEvents="none">
              <Text style={styles.emptyHintTitle}>Leave a little drawing</Text>
              <Text style={styles.emptyHintSub}>
                Smooth strokes, typed notes & stickers — saved offline too
              </Text>
            </View>
          ) : null}
        </View>
      </GestureDetector>

      {textMode ? (
        <View style={styles.textComposerRow}>
          <TextInput
            value={draftText}
            onChangeText={setDraftText}
            placeholder="Type a cute label..."
            placeholderTextColor={COLORS.textMuted}
            style={styles.textComposerInput}
            maxLength={40}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={handleAddText}
          />
          <Pressable onPress={handleAddText} style={styles.textAddBtn}>
            <Text style={styles.textAddBtnText}>Place</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              setTextMode(false);
              setDraftText('');
            }}
            style={styles.textCancelBtn}
          >
            <Text style={styles.secondaryBtnText}>×</Text>
          </Pressable>
        </View>
      ) : null}

      <View style={styles.controlsCard}>
        <View style={styles.controlGroup}>
          <Text style={styles.controlLabel}>Ink & Stamps</Text>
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
            <Pressable
              onPress={() => setTextMode((v) => !v)}
              style={[styles.textToolBtn, textMode && styles.widthPillActive]}
              accessibilityLabel="Add text label"
            >
              <Text style={[styles.textToolGlyph, textMode && styles.widthTextActive]}>T</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.stickerRow}>
          {STICKERS.map((emoji) => (
            <Pressable
              key={emoji}
              onPress={() => handleStampSticker(emoji)}
              style={({ pressed }) => [styles.stickerPill, pressed && styles.btnPressed]}
              accessibilityLabel={`Stamp ${emoji}`}
            >
              <Text style={styles.stickerPillText}>{emoji}</Text>
            </Pressable>
          ))}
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
            disabled={history.length === 0}
            style={({ pressed }) => [
              styles.secondaryBtn,
              history.length === 0 && styles.btnDisabled,
              pressed && styles.btnPressed,
            ]}
          >
            <Text style={styles.secondaryBtnText}>Undo</Text>
          </Pressable>

          <Pressable
            onPress={handleClear}
            disabled={!hasContent}
            style={({ pressed }) => [
              styles.secondaryBtn,
              !hasContent && styles.btnDisabled,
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
    gap: 10,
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
    minHeight: 240,
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    overflow: 'hidden',
  },
  textOverlay: {
    position: 'absolute',
    maxWidth: 180,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
    backgroundColor: 'rgba(255, 248, 245, 0.85)',
  },
  textOverlayLabel: {
    fontWeight: '700',
    textAlign: 'center',
  },
  stickerOverlay: {
    position: 'absolute',
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stickerEmoji: {
    fontSize: 28,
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
  textComposerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 8,
  },
  textComposerInput: {
    flex: 1,
    backgroundColor: COLORS.bg,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 14,
    color: COLORS.text,
  },
  textAddBtn: {
    backgroundColor: COLORS.roseDark,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  textAddBtnText: {
    color: COLORS.surface,
    fontSize: 13,
    fontWeight: '700',
  },
  textCancelBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: COLORS.blush,
  },
  controlsCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 10,
  },
  controlGroup: {
    gap: 6,
  },
  controlLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  swatchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
  },
  swatch: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  swatchSelected: {
    borderColor: COLORS.text,
    transform: [{ scale: 1.1 }],
  },
  textToolBtn: {
    marginLeft: 'auto',
    width: 34,
    height: 30,
    borderRadius: 10,
    backgroundColor: COLORS.blush,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textToolGlyph: {
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.roseDark,
  },
  stickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  stickerPill: {
    flex: 1,
    backgroundColor: COLORS.bg,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 6,
    alignItems: 'center',
  },
  stickerPillText: {
    fontSize: 19,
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
