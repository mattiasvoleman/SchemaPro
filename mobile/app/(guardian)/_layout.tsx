import React from 'react';
import { Tabs } from 'expo-router';
import { useI18n } from '../../src/context/LocaleContext';
import { useTabScreenOptions } from '../../src/screens/tabScreenOptions';
import { TabGlyph } from '../../src/screens/TabGlyph';

/**
 * Guardian shell — children and absence, each child's schedule, leave requests,
 * the messages the school asks them to confirm (Kvittens), notifications,
 * settings. A push or an inbox row about such a message opens Meddelanden
 * (services/auth/appGate.ts ackTarget).
 */
export default function GuardianLayout(): React.JSX.Element {
  const { t } = useI18n();
  const screenOptions = useTabScreenOptions();
  return (
    <Tabs
      screenOptions={screenOptions}
    >
      <Tabs.Screen
        name="children"
        options={{
          title: t('tabs.children'),
          tabBarIcon: ({ color, focused }) => <TabGlyph glyph="⌂" color={color} focused={focused} />,
        }}
      />
      {/* A child's attendance, opened from Barn and not a tab of its own: the bar has six already. */}
      <Tabs.Screen name="attendance" options={{ href: null }} />
      <Tabs.Screen
        name="schedule"
        options={{
          title: t('tabs.schedule'),
          tabBarIcon: ({ color, focused }) => <TabGlyph glyph="▦" color={color} focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="leave"
        options={{
          title: t('tabs.leave'),
          tabBarIcon: ({ color, focused }) => <TabGlyph glyph="✈" color={color} focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="acknowledgements"
        options={{
          title: t('acks.tab'),
          tabBarIcon: ({ color, focused }) => <TabGlyph glyph="✉" color={color} focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="notifications"
        options={{
          title: t('tabs.notifications'),
          tabBarIcon: ({ color, focused }) => <TabGlyph glyph="🔔" color={color} focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: t('tabs.settings'),
          tabBarIcon: ({ color, focused }) => <TabGlyph glyph="⚙" color={color} focused={focused} />,
        }}
      />
    </Tabs>
  );
}
