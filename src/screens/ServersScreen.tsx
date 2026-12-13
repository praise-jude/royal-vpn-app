import { useMemo, useState } from 'react';
import { View, Text, TextInput, FlatList, RefreshControl, ActivityIndicator, Pressable, StyleSheet } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { colors, font, radii } from '../theme';
import { useVpnStore } from '../store/useVpnStore';
import ServerRow from '../components/ServerRow';
import { useAuthStore } from '../store/useAuthStore';
import { rankServers } from '../lib/smart';

type Filter = 'all' | 'free' | 'vip' | 'dedicated' | 'favorites';
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'free', label: 'Free' }, { id: 'vip', label: 'VIP' }, { id: 'dedicated', label: 'Dedicated' }, { id: 'favorites', label: 'Favourites' },
];

export default function ServersScreen() {
  const navigation = useNavigation<any>();
  const servers = useVpnStore((s) => s.servers);
  const loading = useVpnStore((s) => s.serversLoading);
  const error = useVpnStore((s) => s.serversError);
  const serverId = useVpnStore((s) => s.serverId);
  const favorites = useVpnStore((s) => s.favorites);
  const loadServers = useVpnStore((s) => s.loadServers);
  const selectServer = useVpnStore((s) => s.selectServer);
  const toggleFavorite = useVpnStore((s) => s.toggleFavorite);
  const smartConnect = useVpnStore((s) => s.smartConnect);
  const latency = useVpnStore((s) => s.latency);
  const sessions = useVpnStore((s) => s.sessions);
  const paid = useAuthStore((s) => (s.user?.planId ?? 'free') !== 'free');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');

  // The last three different servers used that still exist.
  const recent = useMemo(() => {
    const ids = [...new Set(sessions.map((s) => s.serverId))];
    return ids.map((id) => servers.find((s) => s.id === id)).filter((s) => !!s).slice(0, 3);
  }, [sessions, servers]);
  const filters = FILTERS.filter((f) => f.id !== 'dedicated' || servers.some((s) => s.tier === 'dedicated'));

  const bestId = useMemo(() => {
    // Only worth a badge when there's a choice.
    const up = rankServers(servers, paid, latency);
    return up.length < 2 ? undefined : up[0].id;
  }, [servers, paid, latency]);

  // Favourites first, then live servers, then coming soon; filtered by the search box.
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rank = (s: (typeof servers)[number]) => (favorites[s.id] && s.live ? 0 : s.live ? 1 : 2);
    return servers
      .filter((s) => !q || s.city.toLowerCase().includes(q) || s.country.toLowerCase().includes(q))
      .filter((s) => filter === 'all' || (filter === 'favorites' ? favorites[s.id] : s.tier === filter))
      .sort((a, b) => rank(a) - rank(b));
  }, [servers, favorites, query, filter]);

  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Servers</Text>
      <Text style={styles.subtitle}>Choose the best gateway for you</Text>

      <View style={styles.searchBar}>
        <FontAwesome6 name="magnifying-glass" size={13} color="rgba(255,255,255,0.4)" />
        <TextInput
          style={styles.search}
          value={query}
          onChangeText={setQuery}
          placeholder="Search country or city"
          placeholderTextColor="rgba(255,255,255,0.4)"
          autoCorrect={false}
          returnKeyType="search"
        />
        {!!query && (
          <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityLabel="Clear search">
            <FontAwesome6 name="xmark" size={13} color="rgba(255,255,255,0.5)" />
          </Pressable>
        )}
      </View>

      <View style={styles.chips}>
        {filters.map((f) => (
          <Pressable key={f.id} style={[styles.chip, filter === f.id && styles.chipOn]} onPress={() => setFilter(f.id)} accessibilityState={{ selected: filter === f.id }}>
            <Text style={[styles.chipText, filter === f.id && { color: '#000' }]}>{f.label}</Text>
          </Pressable>
        ))}
      </View>

      <Pressable style={styles.smart} onPress={() => { void smartConnect(); navigation.navigate('Home'); }}>
        <FontAwesome6 name="bolt" size={13} color="#000" />
        <Text style={styles.smartText}>Connect to the best server</Text>
      </Pressable>

      {recent.length > 0 && !query && (
        <View style={styles.chips}>
          <Text style={styles.recentLabel}>Recent</Text>
          {recent.map((s) => (
            <Pressable key={s.id} style={styles.chip} disabled={s.status !== 'AVAILABLE'} onPress={() => { void selectServer(s.id); navigation.navigate('Home'); }}>
              <Text style={[styles.chipText, s.status !== 'AVAILABLE' && { color: colors.textFaint }]}>{s.flag} {s.city}</Text>
            </Pressable>
          ))}
        </View>
      )}

      {error && (
        <Pressable style={styles.errorBox} onPress={loadServers}>
          <Text style={styles.errorText}>{error} Tap to retry.</Text>
        </Pressable>
      )}
      {loading && !servers.length && <ActivityIndicator color={colors.orange} style={{ marginTop: 30 }} />}

      <FlatList
        data={list}
        keyExtractor={(item) => item.id}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={loading && servers.length > 0} onRefresh={loadServers} tintColor={colors.orange} />}
        ListEmptyComponent={!loading && servers.length > 0 ? <Text style={styles.empty}>{query ? `No locations match “${query}”.` : 'No locations in this list yet.'}</Text> : null}
        renderItem={({ item }) => (
          <ServerRow
            server={item}
            selected={item.id === serverId}
            favorite={!!favorites[item.id]}
            best={item.id === bestId}
            onSelect={() => { selectServer(item.id); navigation.navigate('Home'); }}
            onToggleFavorite={() => toggleFavorite(item.id)}
          />
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 12 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 9999, backgroundColor: colors.surface },
  chipOn: { backgroundColor: colors.orange },
  chipText: { fontFamily: font.semiBold, fontSize: 12, color: colors.textPrimary },
  recentLabel: { fontFamily: font.regular, fontSize: 12, color: colors.textMuted },
  smart: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: colors.orange, borderRadius: 9999, paddingVertical: 10, marginBottom: 12 },
  smartText: { fontFamily: font.bold, fontSize: 13, color: '#000' },
  screen: { flex: 1, paddingHorizontal: 20 },
  title: { fontFamily: font.extraBold, fontSize: 25, color: colors.textPrimary, marginBottom: 4 },
  subtitle: { fontFamily: font.regular, fontSize: 13, color: colors.textMuted, marginBottom: 18 },
  searchBar: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.surface, borderRadius: radii.md, paddingHorizontal: 14, marginBottom: 18 },
  search: { flex: 1, paddingVertical: 10, fontFamily: font.regular, fontSize: 14, color: colors.textPrimary },
  errorBox: { backgroundColor: 'rgba(239,68,68,0.12)', borderRadius: radii.md, padding: 12, marginBottom: 14 },
  errorText: { fontFamily: font.regular, fontSize: 13, color: '#FCA5A5' },
  empty: { fontFamily: font.regular, fontSize: 13, color: colors.textMuted, textAlign: 'center', marginTop: 30 },
});
