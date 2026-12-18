import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as SecureStore from "expo-secure-store";
import { router } from "expo-router";

const API_URL = process.env.EXPO_PUBLIC_API_URL ?? "http://10.0.2.2:3001";

export default function Dashboard() {
  const [summary, setSummary] = useState({ assetsMinor: 0, liabilitiesMinor: 0, netWorthMinor: 0, incomeMinor: 0, expenseMinor: 0 });
  const [reminders, setReminders] = useState<Array<{ key: string; title: string; dueDate: string; amountMinor: number; currency: string }>>([]);
  const [insights, setInsights] = useState<{ savingsRate: number; expenseChangePercent: number; topCategory: { categoryName: string } | null; alerts: Array<{ title: string; message: string }> } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    SecureStore.getItemAsync("upf_token").then(async (token) => {
      if (!token) return;
      const headers = { Authorization: `Bearer ${token}` };
      const [summaryResponse, reminderResponse, insightResponse] = await Promise.all([
        fetch(`${API_URL}/api/v1/reports/summary`, { headers }),
        fetch(`${API_URL}/api/v1/reminders/upcoming`, { headers }),
        fetch(`${API_URL}/api/v1/reports/insights`, { headers }),
      ]);
      if (!summaryResponse.ok || !reminderResponse.ok || !insightResponse.ok) throw new Error("Unable to load dashboard.");
      setSummary(await summaryResponse.json());
      const reminderData = await reminderResponse.json() as { items: typeof reminders };
      setReminders(reminderData.items.slice(0, 5));
      setInsights(await insightResponse.json());
    }).catch((cause) => setError(cause instanceof Error ? cause.message : "Unable to load dashboard."));
  }, []);
  const money = (minor: number) => `₹${(minor / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const signOut = async () => {
    const token = await SecureStore.getItemAsync("upf_token");
    if (token) {
      await fetch(`${API_URL}/api/v1/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: "{}",
      });
    }
    await SecureStore.deleteItemAsync("upf_token");
    await SecureStore.deleteItemAsync("upf_user_id");
    router.replace("/");
  };
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}><View><Text style={styles.eyebrow}>PERSONAL FINANCE</Text><Text style={styles.title}>Dashboard</Text></View><Pressable onPress={signOut}><Text style={styles.signOut}>Sign out</Text></Pressable></View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View style={[styles.card, styles.primary]}>
        <Text style={styles.labelLight}>Net worth</Text>
        <Text style={styles.valueLight}>{money(summary.netWorthMinor)}</Text>
      </View>
      <View style={styles.row}>
        <View style={styles.card}><Text style={styles.label}>Assets</Text><Text style={styles.value}>{money(summary.assetsMinor)}</Text></View>
        <View style={styles.card}><Text style={styles.label}>Liabilities</Text><Text style={styles.value}>{money(summary.liabilitiesMinor)}</Text></View>
      </View>
      {insights && <View style={[styles.card, styles.reminderCard]}>
        <Text style={styles.sectionTitle}>Financial insights</Text>
        <Text style={styles.label}>Savings rate · <Text style={styles.reminderTitle}>{insights.savingsRate}%</Text></Text>
        <Text style={styles.label}>Expense change · <Text style={styles.reminderTitle}>{insights.expenseChangePercent > 0 ? "+" : ""}{insights.expenseChangePercent}%</Text></Text>
        {insights.topCategory && <Text style={styles.label}>Top category · <Text style={styles.reminderTitle}>{insights.topCategory.categoryName}</Text></Text>}
        {insights.alerts.slice(0, 2).map((alert) => <Text key={alert.title} style={styles.insightAlert}>{alert.title}: {alert.message}</Text>)}
      </View>}
      <View style={[styles.card, styles.reminderCard]}>
        <Text style={styles.sectionTitle}>Upcoming payments</Text>
        {reminders.map((reminder) => <View key={reminder.key} style={styles.reminderRow}>
          <View style={styles.reminderText}><Text style={styles.reminderTitle}>{reminder.title}</Text><Text style={styles.label}>Due {reminder.dueDate}</Text></View>
          <Text style={styles.reminderAmount}>{money(reminder.amountMinor)}</Text>
        </View>)}
        {reminders.length === 0 && <Text style={styles.label}>No upcoming bills or EMI reminders.</Text>}
      </View>
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#f4f7f4", padding: 18 },
  eyebrow: { color: "#718078", letterSpacing: 1, fontWeight: "800", fontSize: 11 },
  title: { fontSize: 30, fontWeight: "800", color: "#17332a", marginBottom: 18 },
  row: { flexDirection: "row", gap: 12 },
  card: { flex: 1, backgroundColor: "white", borderRadius: 16, padding: 18, borderWidth: 1, borderColor: "#e5ebe7", marginBottom: 12 },
  primary: { backgroundColor: "#1f8059", borderColor: "#1f8059" },
  label: { color: "#718078", marginBottom: 8 },
  labelLight: { color: "#dcebe3", marginBottom: 8 },
  value: { color: "#17332a", fontSize: 20, fontWeight: "800" },
  valueLight: { color: "white", fontSize: 28, fontWeight: "800" },
  header: { flexDirection:"row",alignItems:"center",justifyContent:"space-between" },
  signOut: { color:"#1f8059",fontWeight:"700" },
  error: { color:"#b33a34",marginBottom:10 },
  reminderCard: { flex: 0 },
  sectionTitle: { color:"#17332a",fontSize:16,fontWeight:"800",marginBottom:8 },
  reminderRow: { flexDirection:"row",justifyContent:"space-between",alignItems:"center",borderTopWidth:1,borderTopColor:"#edf1ee",paddingVertical:10 },
  reminderText: { flex:1,paddingRight:8 },
  reminderTitle: { color:"#17332a",fontWeight:"700" },
  reminderAmount: { color:"#17332a",fontWeight:"800" },
  insightAlert: { color:"#5d6d66",marginTop:6 },
});
