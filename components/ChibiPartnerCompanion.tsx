import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  ChibiCharacter,
  ChibiPose,
  getChibiSprite,
  MOOD_LIST,
  MOOD_META,
} from '../lib/chibiSprites';
import { getSetting, setSetting } from '../lib/db';
import { ROOM_PATHS, subscribeRtdb } from '../lib/firebase';
import {
  AVATAR_MOOD_KEY,
  AvatarMood,
  HeartNudgePayload,
  queueAvatarMood,
  subscribeRemoteUpdates,
  VALID_AVATAR_MOODS,
} from '../lib/outboxSync';
import { COLORS } from './theme';

function isValidMood(val: unknown): val is AvatarMood {
  return typeof val === 'string' && (VALID_AVATAR_MOODS as string[]).includes(val);
}

/**
 * Renders ONLY the partner's chibi avatar perched on the top-right rim of the Hero card:
 * - On Me Mode (viewerRole = 'me') -> shows Girl chibi (Mommy) in her current mood.
 * - On Her Mode (viewerRole = 'her') -> shows Boy chibi (Him) in his current mood.
 */
export function PartnerMoodPeek({
  viewerRole,
  onPress,
}: {
  viewerRole: 'me' | 'her';
  onPress?: () => void;
}) {
  const partnerRole: 'me' | 'her' = viewerRole === 'me' ? 'her' : 'me';
  const partnerCharacter: ChibiCharacter = partnerRole === 'her' ? 'girl' : 'boy';
  const partnerName = partnerRole === 'her' ? 'Mommy' : 'Him';

  const [partnerMood, setPartnerMood] = useState<AvatarMood>('miss');
  const motion = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    let mounted = true;
    getSetting(AVATAR_MOOD_KEY(partnerRole))
      .then((raw) => {
        if (mounted && isValidMood(raw)) {
          setPartnerMood(raw);
        }
      })
      .catch(() => {});

    const unsub = subscribeRtdb<{ mood?: string; updatedAt?: number }>(
      ROOM_PATHS.mood(partnerRole),
      (val) => {
        if (!mounted || !val || !isValidMood(val.mood)) return;
        setPartnerMood(val.mood);
        void setSetting(AVATAR_MOOD_KEY(partnerRole), val.mood).catch(() => {});
      }
    );

    const unsubRemote = subscribeRemoteUpdates((ev) => {
      const polledMood = ev.moods?.[partnerRole];
      if (!mounted || !polledMood || !isValidMood(polledMood)) return;
      setPartnerMood(polledMood);
    });

    return () => {
      mounted = false;
      unsub();
      unsubRemote();
    };
  }, [partnerRole]);

  useEffect(() => {
    motion.stopAnimation();
    motion.setValue(0);

    const dur =
      partnerMood === 'angry'
        ? 140
        : partnerMood === 'funny'
          ? 340
          : partnerMood === 'upset'
            ? 500
            : partnerMood === 'happy'
              ? 620
              : partnerMood === 'sad'
                ? 1000
                : 1350;

    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(motion, {
          toValue: 1,
          duration: dur,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(motion, {
          toValue: -1,
          duration: dur,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(motion, {
          toValue: 0,
          duration: dur,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [motion, partnerMood]);

  const animatedStyle = (() => {
    if (partnerMood === 'angry') {
      return {
        transform: [
          {
            translateX: motion.interpolate({ inputRange: [-1, 1], outputRange: [-3, 3] }),
          },
          {
            rotate: motion.interpolate({ inputRange: [-1, 1], outputRange: ['-3deg', '3deg'] }),
          },
        ],
      };
    }
    if (partnerMood === 'funny') {
      return {
        transform: [
          {
            translateY: motion.interpolate({ inputRange: [-1, 0, 1], outputRange: [-4, 0, -4] }),
          },
          {
            rotate: motion.interpolate({ inputRange: [-1, 1], outputRange: ['-5deg', '5deg'] }),
          },
        ],
      };
    }
    if (partnerMood === 'happy') {
      return {
        transform: [
          {
            translateY: motion.interpolate({ inputRange: [-1, 0, 1], outputRange: [-5, 0, -5] }),
          },
          {
            rotate: motion.interpolate({ inputRange: [-1, 1], outputRange: ['-2.5deg', '2.5deg'] }),
          },
        ],
      };
    }
    if (partnerMood === 'upset') {
      return {
        transform: [
          {
            rotate: motion.interpolate({ inputRange: [-1, 1], outputRange: ['-4deg', '4deg'] }),
          },
        ],
      };
    }
    if (partnerMood === 'tired') {
      return {
        transform: [
          {
            scaleY: motion.interpolate({ inputRange: [-1, 1], outputRange: [0.96, 1.03] }),
          },
          {
            translateY: motion.interpolate({ inputRange: [-1, 1], outputRange: [2, -1] }),
          },
        ],
      };
    }
    if (partnerMood === 'sad') {
      return {
        transform: [
          {
            translateY: motion.interpolate({ inputRange: [-1, 1], outputRange: [0, 3] }),
          },
          {
            rotate: motion.interpolate({ inputRange: [-1, 1], outputRange: ['-1.5deg', '1.5deg'] }),
          },
        ],
      };
    }
    // miss
    return {
      transform: [
        {
          rotate: motion.interpolate({ inputRange: [-1, 1], outputRange: ['-3deg', '3deg'] }),
        },
        {
          translateY: motion.interpolate({ inputRange: [-1, 0, 1], outputRange: [-2, 0, -2] }),
        },
      ],
    };
  })();

  const meta = MOOD_META[partnerMood];

  return (
    <Pressable
      onPress={onPress}
      style={styles.peekWrap}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={`${partnerName} is feeling ${meta.label}`}
    >
      <Animated.View style={animatedStyle}>
        <Image
          source={getChibiSprite(partnerCharacter, partnerMood)}
          style={styles.peekImage}
          resizeMode="contain"
        />
      </Animated.View>
      <View style={styles.partnerPill}>
        <Text style={styles.partnerPillText} numberOfLines={1}>
          {partnerName} · {meta.label} {meta.emoji}
        </Text>
      </View>
    </Pressable>
  );
}

/**
 * Compact pill button to pick your own mood (opens a 3x2 grid of your own character's stickers)
 * so your partner sees your live mood avatar perched on top of their Hero card.
 */
export function MyMoodTriggerPill({ viewerRole }: { viewerRole: 'me' | 'her' }) {
  const myCharacter: ChibiCharacter = viewerRole === 'her' ? 'girl' : 'boy';
  const [myMood, setMyMood] = useState<AvatarMood>('happy');
  const [pickerVisible, setPickerVisible] = useState(false);

  useEffect(() => {
    let mounted = true;
    getSetting(AVATAR_MOOD_KEY(viewerRole))
      .then((raw) => {
        if (mounted && isValidMood(raw)) {
          setMyMood(raw);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [viewerRole]);

  const handleSelectMood = useCallback(
    async (mood: AvatarMood) => {
      setMyMood(mood);
      setPickerVisible(false);
      void Haptics.selectionAsync();
      try {
        await queueAvatarMood(viewerRole, mood);
      } catch {
        // Non-fatal offline-first
      }
    },
    [viewerRole]
  );

  const meta = MOOD_META[myMood];

  return (
    <>
      <Pressable
        onPress={() => setPickerVisible(true)}
        style={({ pressed }) => [styles.myMoodBtn, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel="Change your mood avatar"
      >
        <Text style={styles.myMoodText}>
          My mood: {meta.emoji} {meta.label}
        </Text>
      </Pressable>

      <Modal
        visible={pickerVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setPickerVisible(false)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setPickerVisible(false)}>
          <Pressable style={styles.pickerSheet} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.pickerTitle}>How are you feeling?</Text>
            <Text style={styles.pickerSub}>
              {viewerRole === 'me'
                ? 'Mommy sees your chibi mood on top of her home screen'
                : 'He sees your chibi mood on top of his home screen'}
            </Text>

            <View style={styles.moodGrid}>
              {MOOD_LIST.map((item) => {
                const active = myMood === item.key;
                return (
                  <Pressable
                    key={item.key}
                    onPress={() => {
                      void handleSelectMood(item.key);
                    }}
                    style={[styles.moodTile, active && styles.moodTileActive]}
                  >
                    <Image
                      source={getChibiSprite(myCharacter, item.key)}
                      style={styles.moodTileImg}
                      resizeMode="contain"
                    />
                    <Text style={[styles.moodTileLabel, active && styles.moodTileLabelActive]}>
                      {item.label} {item.emoji}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

type BurstState = {
  visible: boolean;
  character: ChibiCharacter;
  pose: ChibiPose;
  caption: string;
  sub: string;
};

/**
 * Manages both:
 *  - Send Heart burst (your character sends a glowing heart)
 *  - Receive Heart burst (your character Notices & Catches '!' -> Giggles 'hihi ♡')
 */
export function useHeartBurstController(viewerRole: 'me' | 'her') {
  const partnerRole: 'me' | 'her' = viewerRole === 'me' ? 'her' : 'me';
  const myCharacter: ChibiCharacter = viewerRole === 'her' ? 'girl' : 'boy';
  const seenKey = `last_seen_nudge_ts_${viewerRole}`;

  const [burst, setBurst] = useState<BurstState>({
    visible: false,
    character: myCharacter,
    pose: 'send',
    caption: '',
    sub: '',
  });
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  const clearTimers = useCallback(() => {
    for (const t of timersRef.current) clearTimeout(t);
    timersRef.current = [];
  }, []);

  const hideBurst = useCallback(() => {
    clearTimers();
    setBurst((prev) => ({ ...prev, visible: false }));
  }, [clearTimers]);

  const triggerSendBurst = useCallback(() => {
    clearTimers();
    setBurst({
      visible: true,
      character: myCharacter,
      pose: 'send',
      caption: viewerRole === 'me' ? 'Sending a heart to Mommy ♡' : 'Sending a heart to him ♡',
      sub: 'Flying straight over...',
    });
    timersRef.current.push(
      setTimeout(() => {
        hideBurst();
      }, 2100)
    );
  }, [clearTimers, hideBurst, myCharacter, viewerRole]);

  const triggerReceiveBurst = useCallback(() => {
    clearTimers();
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setBurst({
      visible: true,
      character: myCharacter,
      pose: 'catch',
      caption:
        viewerRole === 'me'
          ? 'Mommy sent you a heart! !'
          : 'He sent you a heart! !',
      sub: 'Reaching out to catch it...',
    });
    timersRef.current.push(
      setTimeout(() => {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setBurst({
          visible: true,
          character: myCharacter,
          pose: 'giggle',
          caption:
            viewerRole === 'me'
              ? 'Caught Mommy’s heart! ♡'
              : 'Caught his heart! ♡',
          sub: 'hihi ♡ · tap anywhere to close',
        });
      }, 1050)
    );
    timersRef.current.push(
      setTimeout(() => {
        hideBurst();
      }, 3600)
    );
  }, [clearTimers, hideBurst, myCharacter, viewerRole]);

  useEffect(() => {
    let mounted = true;
    let lastSeen = 0;
    let initialized = false;

    const init = getSetting(seenKey)
      .then((raw) => {
        if (raw) {
          const parsed = Number(raw);
          if (Number.isFinite(parsed)) lastSeen = parsed;
        }
        initialized = true;
      })
      .catch(() => {
        initialized = true;
      });

    const handleIncomingNudge = (val: HeartNudgePayload | null | undefined) => {
      if (!mounted || !val || val.sender !== partnerRole || typeof val.sentAt !== 'number') {
        return;
      }
      void init.then(() => {
        if (!mounted || !initialized) return;
        // On very first install with no stored timestamp, record baseline so old nudges don't pop
        if (lastSeen === 0) {
          lastSeen = val.sentAt;
          void setSetting(seenKey, String(val.sentAt)).catch(() => {});
          return;
        }
        if (val.sentAt > lastSeen) {
          lastSeen = val.sentAt;
          void setSetting(seenKey, String(val.sentAt)).catch(() => {});
          triggerReceiveBurst();
        }
      });
    };

    const unsub = subscribeRtdb<HeartNudgePayload>(ROOM_PATHS.nudgeLatest, handleIncomingNudge);
    const unsubRemote = subscribeRemoteUpdates((ev) => {
      if (ev.nudge) handleIncomingNudge(ev.nudge);
    });

    return () => {
      mounted = false;
      clearTimers();
      unsub();
      unsubRemote();
    };
  }, [clearTimers, partnerRole, seenKey, triggerReceiveBurst]);

  return {
    burst,
    hideBurst,
    triggerSendBurst,
    triggerReceiveBurst,
  };
}

export function HeartStickerBurstModal({
  burst,
  onClose,
}: {
  burst: BurstState;
  onClose: () => void;
}) {
  const scaleAnim = useRef(new Animated.Value(0.6)).current;
  const wiggleAnim = useRef(new Animated.Value(0)).current;
  const floatAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!burst.visible) return;
    scaleAnim.setValue(0.5);
    wiggleAnim.setValue(0);
    floatAnim.setValue(0);

    Animated.spring(scaleAnim, {
      toValue: 1,
      friction: 5,
      tension: 90,
      useNativeDriver: true,
    }).start();

    const wiggleLoop =
      burst.pose === 'giggle'
        ? Animated.loop(
            Animated.sequence([
              Animated.timing(wiggleAnim, {
                toValue: 1,
                duration: 210,
                easing: Easing.inOut(Easing.sin),
                useNativeDriver: true,
              }),
              Animated.timing(wiggleAnim, {
                toValue: -1,
                duration: 210,
                easing: Easing.inOut(Easing.sin),
                useNativeDriver: true,
              }),
            ])
          )
        : null;
    wiggleLoop?.start();

    const floatLoop = Animated.loop(
      Animated.timing(floatAnim, {
        toValue: 1,
        duration: 1300,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      })
    );
    floatLoop.start();

    return () => {
      wiggleLoop?.stop();
      floatLoop.stop();
    };
  }, [burst.pose, burst.visible, floatAnim, scaleAnim, wiggleAnim]);

  const rotate = wiggleAnim.interpolate({
    inputRange: [-1, 1],
    outputRange: ['-4deg', '4deg'],
  });
  const miniHeartY = floatAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [8, -28],
  });
  const miniHeartOpacity = floatAnim.interpolate({
    inputRange: [0, 0.25, 1],
    outputRange: [0, 1, 0],
  });

  return (
    <Modal
      visible={burst.visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable style={styles.modalBackdrop} onPress={onClose}>
        <Pressable style={styles.burstCard} onPress={onClose}>
          <Animated.Text
            style={[
              styles.miniHeart,
              styles.miniHeartLeft,
              { opacity: miniHeartOpacity, transform: [{ translateY: miniHeartY }] },
            ]}
          >
            💖
          </Animated.Text>
          <Animated.Text
            style={[
              styles.miniHeart,
              styles.miniHeartRight,
              { opacity: miniHeartOpacity, transform: [{ translateY: miniHeartY }] },
            ]}
          >
            💕
          </Animated.Text>
          <Animated.Image
            source={getChibiSprite(burst.character, burst.pose)}
            style={[
              styles.burstImage,
              { transform: [{ scale: scaleAnim }, { rotate }] },
            ]}
            resizeMode="contain"
          />
          <Text style={styles.burstCaption}>{burst.caption}</Text>
          <Text style={styles.burstSub}>{burst.sub}</Text>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  peekWrap: {
    position: 'absolute',
    top: 0,
    right: 14,
    zIndex: 20,
    alignItems: 'center',
  },
  peekImage: {
    width: 108,
    height: 72,
  },
  partnerPill: {
    marginTop: -6,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
    elevation: 2,
  },
  partnerPillText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.roseDark,
  },
  myMoodBtn: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  myMoodText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.text,
  },
  pressed: {
    opacity: 0.85,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(74, 51, 51, 0.34)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  pickerSheet: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: COLORS.bg,
    borderRadius: 24,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    padding: 18,
    gap: 10,
  },
  pickerTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.text,
    textAlign: 'center',
  },
  pickerSub: {
    fontSize: 12,
    color: COLORS.textMuted,
    textAlign: 'center',
    marginBottom: 4,
  },
  moodGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'space-between',
  },
  moodTile: {
    width: '31%',
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    paddingVertical: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
    gap: 4,
  },
  moodTileActive: {
    backgroundColor: COLORS.blush,
    borderColor: COLORS.roseDark,
  },
  moodTileImg: {
    width: 72,
    height: 48,
  },
  moodTileLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.text,
    textAlign: 'center',
  },
  moodTileLabelActive: {
    color: COLORS.roseDark,
    fontWeight: '700',
  },
  burstCard: {
    position: 'relative',
    width: 270,
    backgroundColor: COLORS.bg,
    borderRadius: 28,
    borderWidth: 2,
    borderColor: COLORS.border,
    paddingVertical: 22,
    paddingHorizontal: 20,
    alignItems: 'center',
    elevation: 6,
  },
  burstImage: {
    width: 176,
    height: 162,
  },
  burstCaption: {
    marginTop: 8,
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.text,
    textAlign: 'center',
  },
  burstSub: {
    marginTop: 3,
    fontSize: 12,
    color: COLORS.textMuted,
    textAlign: 'center',
  },
  miniHeart: {
    position: 'absolute',
    fontSize: 20,
  },
  miniHeartLeft: {
    left: 20,
    top: 40,
  },
  miniHeartRight: {
    right: 20,
    top: 34,
  },
});
