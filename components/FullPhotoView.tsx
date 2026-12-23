import React, { useState } from 'react';
import {
  Image,
  ImageLoadEvent,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { COLORS } from './theme';

export type FullPhotoViewProps = {
  uri: string;
  maxHeight?: number;
  borderRadius?: number;
  showHint?: boolean;
};

/**
 * Displays a photo uncropped at its natural aspect ratio across any screen size,
 * and opens a full-screen lightbox modal when tapped.
 */
export function FullPhotoView({
  uri,
  maxHeight = 440,
  borderRadius = 16,
  showHint = true,
}: FullPhotoViewProps) {
  const [aspectRatio, setAspectRatio] = useState(4 / 3);
  const [fullscreen, setFullscreen] = useState(false);

  const handleLoad = (e: ImageLoadEvent) => {
    const src = e.nativeEvent?.source;
    if (src && src.width > 0 && src.height > 0) {
      const ratio = src.width / src.height;
      setAspectRatio(Math.max(0.55, Math.min(2.0, ratio)));
    }
  };

  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={() => setFullscreen(true)}
        style={({ pressed }) => [pressed && styles.pressed]}
        accessibilityRole="imagebutton"
        accessibilityLabel="View full photo"
      >
        <Image
          source={{ uri }}
          resizeMode="contain"
          onLoad={handleLoad}
          style={[
            styles.image,
            {
              aspectRatio,
              maxHeight,
              borderRadius,
            },
          ]}
        />
      </Pressable>
      {showHint ? (
        <Text style={styles.hint}>Tap photo to view full screen</Text>
      ) : null}

      <Modal
        visible={fullscreen}
        transparent
        animationType="fade"
        onRequestClose={() => setFullscreen(false)}
      >
        <SafeAreaView style={styles.modalBackdrop}>
          <Pressable
            onPress={() => setFullscreen(false)}
            style={styles.closeBtn}
            accessibilityRole="button"
            accessibilityLabel="Close full screen photo"
          >
            <Text style={styles.closeBtnText}>Close</Text>
          </Pressable>
          <Pressable
            style={styles.modalImageWrap}
            onPress={() => setFullscreen(false)}
          >
            <Image
              source={{ uri }}
              resizeMode="contain"
              style={styles.modalImage}
            />
          </Pressable>
        </SafeAreaView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: '100%',
    gap: 4,
  },
  image: {
    width: '100%',
    backgroundColor: COLORS.blush,
  },
  hint: {
    fontSize: 11,
    color: COLORS.textMuted,
    textAlign: 'right',
  },
  pressed: {
    opacity: 0.9,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.94)',
    justifyContent: 'center',
  },
  closeBtn: {
    position: 'absolute',
    top: 48,
    right: 20,
    zIndex: 10,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  closeBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  modalImageWrap: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 12,
  },
  modalImage: {
    width: '100%',
    height: '100%',
  },
});
