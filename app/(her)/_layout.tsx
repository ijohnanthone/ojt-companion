import { Tabs } from 'expo-router';
import React from 'react';
import { ColorValue, Text } from 'react-native';
import { COLORS } from '../../components/theme';

function TabGlyph({ symbol, color }: { symbol: string; color: ColorValue }) {
  return <Text style={{ fontSize: 18, color, lineHeight: 22 }}>{symbol}</Text>;
}

export default function HerTabsLayout() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarHideOnKeyboard: true,
        sceneStyle: { backgroundColor: COLORS.bg },
        tabBarActiveTintColor: COLORS.roseDark,
        tabBarInactiveTintColor: COLORS.textMuted,
        tabBarStyle: {
          backgroundColor: COLORS.surface,
          borderTopColor: COLORS.border,
          borderTopWidth: 1,
          height: 64,
          paddingBottom: 8,
          paddingTop: 6,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: '600',
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Today',
          tabBarIcon: ({ color }) => <TabGlyph symbol="♡" color={color} />,
        }}
      />
      <Tabs.Screen
        name="comfort"
        options={{
          title: 'Comfort',
          tabBarIcon: ({ color }) => <TabGlyph symbol="❀" color={color} />,
        }}
      />
      <Tabs.Screen
        name="canvas"
        options={{
          title: 'Doodle',
          tabBarIcon: ({ color }) => <TabGlyph symbol="✎" color={color} />,
        }}
      />
      <Tabs.Screen
        name="writeback"
        options={{
          title: 'Our Chat',
          tabBarIcon: ({ color }) => <TabGlyph symbol="✉" color={color} />,
        }}
      />
    </Tabs>
  );
}
