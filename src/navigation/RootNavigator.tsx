import { useEffect, useState } from 'react';
import { View, Text, ActivityIndicator, Platform, StyleSheet } from 'react-native';
import { NavigationContainer, DarkTheme } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import HomeScreen from '../screens/HomeScreen';
import ServersScreen from '../screens/ServersScreen';
import SecurityScreen from '../screens/SecurityScreen';
import DevicesScreen from '../screens/DevicesScreen';
import SettingsScreen from '../screens/SettingsScreen';
import PlansScreen from '../screens/PlansScreen';
import AuthScreen from '../screens/AuthScreen';
import SplitTunnelScreen from '../screens/SplitTunnelScreen';
import InviteScreen from '../screens/InviteScreen';
import AdminScreen from '../screens/AdminScreen';
import NumbersScreen from '../screens/NumbersScreen';
import TabBar, { TAB_BAR_HEIGHT } from './TabBar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, font, radii } from '../theme';
import { useAuthStore } from '../store/useAuthStore';
import { useVpnStore } from '../store/useVpnStore';
import { readReturnedPayment, verifyPayment } from '../lib/payments';
import { startSessionMonitor } from '../store/sessionMonitor';
import ActivityScreen from '../screens/ActivityScreen';
import ServerControlScreen from '../screens/ServerControlScreen';
import CustomersScreen from '../screens/CustomersScreen';
import PaymentsScreen from '../screens/PaymentsScreen';
import CallBlockerScreen from '../screens/CallBlockerScreen';

// vpn.royalmancloud.com/control is for admins only: it shows the admin screens and nothing else.
// Everyone else belongs on the website.
const CONTROL = Platform.OS === 'web' && typeof window !== 'undefined' && window.location.pathname === '/control';
const WEBSITE = 'https://royal-vpn.royalmancloud.com';

const CONTROL_PAGE = { backgroundColor: colors.bg, paddingTop: 24, width: '100%', maxWidth: 760, alignSelf: 'center' } as const;

const Tab = createBottomTabNavigator();
const Stack = createNativeStackNavigator();

const navTheme = { ...DarkTheme, colors: { ...DarkTheme.colors, background: colors.bg } };

function Tabs() {
  // Keep content clear of the status bar at the top and of the tab bar + the phone's navigation bar at the bottom.
  const insets = useSafeAreaInsets();
  const top = Math.max(58, insets.top + 20);
  const bottom = TAB_BAR_HEIGHT + Math.max(insets.bottom, 10) + 12;
  return (
    <Tab.Navigator
      tabBar={(props) => <TabBar {...props} />}
      screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.bg, paddingTop: top, paddingBottom: bottom } }}
    >
      <Tab.Screen name="Home" component={HomeScreen} />
      <Tab.Screen name="Servers" component={ServersScreen} />
      <Tab.Screen name="Security" component={SecurityScreen} />
      <Tab.Screen name="Devices" component={DevicesScreen} />
      <Tab.Screen name="Settings" component={SettingsScreen} />
    </Tab.Navigator>
  );
}

export default function RootNavigator() {
  const status = useAuthStore((s) => s.status);
  const restore = useAuthStore((s) => s.restore);
  const setUser = useAuthStore((s) => s.setUser);
  const isAdmin = useAuthStore((s) => !!s.user?.isAdmin);
  const loadServers = useVpnStore((s) => s.loadServers);
  const initVpn = useVpnStore((s) => s.init);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => { void restore(); }, [restore]);

  useEffect(() => {
    if (status !== 'signedIn' || CONTROL) return;
    const monitor = startSessionMonitor();
    void monitor.loaded.then(initVpn).then(loadServers);
    // Back from Korapay on the web: confirm the payment with the server.
    const reference = readReturnedPayment();
    if (reference) {
      verifyPayment(reference)
        .then((r) => {
          if (r.paid) { setUser(r.user); setBanner({ ok: true, text: `Payment received. You're on ${r.user.planName}.` }); }
          else setBanner({ ok: false, text: 'Payment not completed. If you were charged, your plan updates within a few minutes.' });
        })
        .catch((e) => setBanner({ ok: false, text: e?.message || 'Could not confirm the payment.' }));
    }
    const id = setInterval(() => { void loadServers(); }, 60000);
    return () => { clearInterval(id); monitor.stop(); };
  }, [status, loadServers, initVpn, setUser]);

  useEffect(() => {
    if (!banner) return;
    const id = setTimeout(() => setBanner(null), 6000);
    return () => clearTimeout(id);
  }, [banner]);

  const notAdmin = CONTROL && status === 'signedIn' && !isAdmin;
  useEffect(() => { if (notAdmin) window.location.replace(WEBSITE); }, [notAdmin]);

  if (status === 'loading' || notAdmin) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={colors.orange} />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <NavigationContainer theme={navTheme}>
        <Stack.Navigator screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
          {status === 'signedIn' && CONTROL ? (
            <>
              <Stack.Screen name="Admin" component={AdminScreen} options={{ contentStyle: CONTROL_PAGE }} />
              <Stack.Screen name="Customers" component={CustomersScreen} options={{ contentStyle: CONTROL_PAGE }} />
              <Stack.Screen name="Payments" component={PaymentsScreen} options={{ contentStyle: CONTROL_PAGE }} />
              <Stack.Screen name="ServerControl" component={ServerControlScreen} options={{ contentStyle: CONTROL_PAGE }} />
            </>
          ) : status === 'signedIn' ? (
            <>
              <Stack.Screen name="Tabs" component={Tabs} />
              <Stack.Screen name="Plans" component={PlansScreen} options={{ contentStyle: { backgroundColor: colors.bg, paddingTop: 58 } }} />
              <Stack.Screen name="SplitTunnel" component={SplitTunnelScreen} options={{ contentStyle: { backgroundColor: colors.bg, paddingTop: 58 } }} />
              <Stack.Screen name="Invite" component={InviteScreen} options={{ contentStyle: { backgroundColor: colors.bg, paddingTop: 58 } }} />
              <Stack.Screen name="Admin" component={AdminScreen} options={{ contentStyle: { backgroundColor: colors.bg, paddingTop: 58 } }} />
              <Stack.Screen name="Customers" component={CustomersScreen} options={{ contentStyle: { backgroundColor: colors.bg, paddingTop: 58 } }} />
              <Stack.Screen name="Payments" component={PaymentsScreen} options={{ contentStyle: { backgroundColor: colors.bg, paddingTop: 58 } }} />
              <Stack.Screen name="CallBlocker" component={CallBlockerScreen} options={{ contentStyle: { backgroundColor: colors.bg, paddingTop: 58 } }} />
              <Stack.Screen name="Activity" component={ActivityScreen} options={{ contentStyle: { backgroundColor: colors.bg, paddingTop: 58 } }} />
              <Stack.Screen name="ServerControl" component={ServerControlScreen} options={{ contentStyle: { backgroundColor: colors.bg, paddingTop: 58 } }} />
              <Stack.Screen name="Numbers" component={NumbersScreen} options={{ contentStyle: { backgroundColor: colors.bg, paddingTop: 58 } }} />
            </>
          ) : (
            <Stack.Screen name="Auth" component={AuthScreen} />
          )}
        </Stack.Navigator>
      </NavigationContainer>
      {banner && (
        <View style={[styles.banner, { backgroundColor: banner.ok ? '#14532D' : '#7F1D1D' }]} pointerEvents="none">
          <Text style={styles.bannerText}>{banner.text}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { position: 'absolute', top: 16, left: 16, right: 16, borderRadius: radii.md, padding: 12 },
  bannerText: { fontFamily: font.medium, fontSize: 13, color: '#fff', textAlign: 'center' },
});
