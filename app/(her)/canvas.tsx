import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DoodleCanvas } from '../../components/DoodleCanvas';
import { COLORS } from '../../components/theme';

export default function HerCanvasScreen() {
  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Text style={styles.title}>Shared Doodle</Text>
        <Text style={styles.subtitle}>Sketch a little hello — it stays cached offline too.</Text>
      </View>
      <View style={styles.canvasWrap}>
        <DoodleCanvas author="her" />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  header: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 10,
    gap: 2,
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    color: COLORS.text,
  },
  subtitle: {
    fontSize: 13,
    color: COLORS.textMuted,
  },
  canvasWrap: {
    flex: 1,
    paddingHorizontal: 16,
    paddingBottom: 16,
  },
});
