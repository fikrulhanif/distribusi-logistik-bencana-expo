import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router/js-tabs';
import type { ComponentProps } from 'react';

import { Colors } from '@/constants/theme';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

export interface RoleTabDefinition {
  name: string;
  label: string;
  icon: IoniconName;
  iconFocused: IoniconName;
}

interface RoleTabLayoutProps {
  tabs: RoleTabDefinition[];
  hiddenScreens?: string[];
}

export function RoleTabLayout({ tabs, hiddenScreens = [] }: RoleTabLayoutProps) {
  return (
    <Tabs
      backBehavior="history"
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: Colors.background },
        tabBarActiveTintColor: Colors.primary,
        tabBarInactiveTintColor: Colors.secondary,
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: '600',
        },
        tabBarStyle: {
          backgroundColor: Colors.surface,
          borderTopColor: Colors.outlineVariant,
          borderTopWidth: 1,
        },
        tabBarItemStyle: {
          minHeight: 48,
          paddingVertical: 4,
        },
        tabBarHideOnKeyboard: true,
      }}>
      {tabs.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: tab.label,
            tabBarLabel: tab.label,
            tabBarIcon: ({ focused, color, size }) => (
              <Ionicons
                name={focused ? tab.iconFocused : tab.icon}
                size={size ?? 22}
                color={typeof color === 'string' ? color : Colors.secondary}
              />
            ),
          }}
        />
      ))}
      {hiddenScreens.map((name) => (
        <Tabs.Screen key={name} name={name} options={{ href: null }} />
      ))}
    </Tabs>
  );
}
