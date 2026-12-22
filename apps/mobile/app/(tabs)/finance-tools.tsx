import {useCallback,useEffect,useState}from "react";
import {AppState,Pressable,SafeAreaView,ScrollView,StyleSheet,Text,View}from "react-native";
import {useFocusEffect,useLocalSearchParams,router}from "expo-router";
import * as SecureStore from "expo-secure-store";
import {Ionicons}from "@expo/vector-icons";
import {adaptThemeColors,useFinovaStyles,useFinovaTheme}from "../../src/theme";

const API_URL=process.env.EXPO_PUBLIC_API_URL??"https://unified-personal-finance.onrender.com";
const money=(minor:number,currency="INR")=>new Intl.NumberFormat("en-IN",{style:"currency",currency,maximumFractionDigits:2}).format(minor/100);
type Section="cards"|"loans"|"bills"|"insights";
type Account={id:string;name:string;account_type:string;currency:string;balanceMinor:number};
type Card={id:string;account_id:string;card_name:string;issuer:string|null;credit_limit_minor:number;statement_day:number|null;due_day:number|null;currency:string};
type Loan={id:string;account_id:string;lender_name:string;loan_type:string;original_principal_minor:number;interest_rate:string;tenure_months:number|null;start_date:string};
type Installment={id:string;loan_id:string;installment_number:number;due_date:string;total_minor:number;paid_minor:number;status:string;lender_name:string};
type Reminder={id:string;type:string;title:string;dueDate:string;amountMinor:number;currency:string;accountName:string};
type Insight={type:string;severity:string;title:string;description:string};

const sections:Array<{id:Section;label:string;icon:"card-outline"|"trending-down-outline"|"calendar-outline"|"sparkles-outline"}>=[
  {id:"cards",label:"Cards",icon:"card-outline"},
  {id:"loans",label:"Loans",icon:"trending-down-outline"},
  {id:"bills",label:"Bills",icon:"calendar-outline"},
  {id:"insights",label:"Insights",icon:"sparkles-outline"}
];

export default function FinanceTools(){
  const params=useLocalSearchParams<{section?:string}>();
  const initialSection=sections.some(item=>item.id===params.section)?params.section as Section:"cards";
  const [section,setSection]=useState<Section>(initialSection);
  useEffect(()=>{if(sections.some(item=>item.id===params.section))setSection(params.section as Section)},[params.section]);
  const {colors}=useFinovaTheme();
  const styles=useFinovaStyles(theme=>adaptThemeColors(baseStyles,theme));
  const [currency,setCurrency]=useState("INR");
  const [accounts,setAccounts]=useState<Account[]>([]);
  const [cards,setCards]=useState<Card[]>([]);
  const [loans,setLoans]=useState<Loan[]>([]);
  const [installments,setInstallments]=useState<Installment[]>([]);
  const [reminders,setReminders]=useState<Reminder[]>([]);
  const [insights,setInsights]=useState<Insight[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");

  const refresh=useCallback(async()=>{
    const token=await SecureStore.getItemAsync("finova_token");
    if(!token)throw new Error("Sign in again to view your financial tools.");
    const headers={Authorization:`Bearer ${token}`};
    const responses=await Promise.all([
      fetch(`${API_URL}/api/v1/reports/summary`,{headers}),
      fetch(`${API_URL}/api/v1/accounts`,{headers}),
      fetch(`${API_URL}/api/v1/credit-cards`,{headers}),
      fetch(`${API_URL}/api/v1/loans`,{headers}),
      fetch(`${API_URL}/api/v1/installments`,{headers}),
      fetch(`${API_URL}/api/v1/reminders/upcoming`,{headers}),
      fetch(`${API_URL}/api/v1/reports/insights`,{headers})
    ]);
    const bodies=await Promise.all(responses.map(response=>response.json()));
    const failed=responses.findIndex(response=>!response.ok);
    if(failed>=0)throw new Error((bodies[failed] as {message?:string}).message??"Could not load financial tools.");
    setCurrency((bodies[0] as {currency:string}).currency);
    const accountItems=(bodies[1] as {items:Array<Omit<Account,"balanceMinor">>}).items;
    const balanceItems=await Promise.all(accountItems.map(async account=>{
      const response=await fetch(`${API_URL}/api/v1/accounts/${account.id}/balance`,{headers});
      if(!response.ok)throw new Error("Could not load linked account balances.");
      const balance=await response.json() as {balanceMinor:number};
      return {...account,balanceMinor:balance.balanceMinor};
    }));
    setAccounts(balanceItems);
    setCards((bodies[2] as {items:Card[]}).items);
    setLoans((bodies[3] as {items:Loan[]}).items);
    setInstallments((bodies[4] as {items:Installment[]}).items);
    setReminders((bodies[5] as {items:Reminder[]}).items);
    setInsights((bodies[6] as {items:Insight[]}).items);
    setError("");
  },[]);

  useFocusEffect(useCallback(()=>{
    let active=true;
    const load=()=>{void refresh().catch(cause=>{if(active)setError(cause instanceof Error?cause.message:"Could not load financial tools.")}).finally(()=>{if(active)setLoading(false)})};
    load();
    const interval=setInterval(()=>{if(AppState.currentState==="active")load()},30_000);
    const subscription=AppState.addEventListener("change",state=>{if(state==="active")load()});
    return()=>{active=false;clearInterval(interval);subscription.remove()};
  },[refresh]));

  const currencyCards=cards.filter(card=>card.currency.toUpperCase()===currency.toUpperCase());
  const currencyLoans=loans.filter(loan=>accounts.find(account=>account.id===loan.account_id)?.currency.toUpperCase()===currency.toUpperCase());
  const outstanding=currencyLoans.reduce((total,loan)=>total+Math.max(0,accounts.find(account=>account.id===loan.account_id)?.balanceMinor??0),0);
  const visibleInstallments=installments.filter(item=>currencyLoans.some(loan=>loan.id===item.loan_id));
  const currencyReminders=reminders.filter(item=>item.currency.toUpperCase()===currency.toUpperCase());

  return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.content}>
    <View style={styles.header}><View><Text style={styles.eyebrow}>YOUR FINANCES</Text><Text style={styles.title}>Financial tools</Text><Text style={styles.subtitle}>Cards, repayments, reminders and insights.</Text></View><Pressable style={styles.backButton}onPress={()=>router.push("/(tabs)/more")}accessibilityRole="button"accessibilityLabel="Back to More"><Ionicons name="arrow-back"size={18}color={colors.accent}/></Pressable></View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false}contentContainerStyle={styles.tabs}>{sections.map(item=><Pressable key={item.id}style={[styles.tab,section===item.id&&styles.tabSelected]}onPress={()=>setSection(item.id)}accessibilityRole="tab"accessibilityState={{selected:section===item.id}}><Ionicons name={item.icon}size={15}color={section===item.id?colors.accent:colors.muted}/><Text style={[styles.tabText,section===item.id&&styles.tabTextSelected]}>{item.label}</Text></Pressable>)}</ScrollView>
    {error&&<Text style={styles.error}accessibilityRole="alert">{error}</Text>}
    {loading?<View style={styles.empty}><Text style={styles.muted}>Loading financial details…</Text></View>:<>
      {section==="cards"&&<View style={styles.panel}>
        <View style={styles.panelHeader}><View><Text style={styles.eyebrow}>CREDIT OVERVIEW</Text><Text style={styles.panelTitle}>Your cards</Text></View><Text style={styles.count}>{currencyCards.length}</Text></View>
        {currencyCards.map(card=>{const account=accounts.find(item=>item.id===card.account_id);const balance=Math.max(0,account?.balanceMinor??0);const utilization=card.credit_limit_minor?Math.min(100,Math.round(balance/card.credit_limit_minor*100)):0;return <View style={styles.item}key={card.id}><View style={styles.itemIcon}><Ionicons name="card-outline"size={18}color={colors.accent}/></View><View style={styles.itemMain}><Text style={styles.itemTitle}>{card.card_name}</Text><Text style={styles.itemMeta}>{card.issuer||account?.name||"Credit card"}{card.due_day?` · due day ${card.due_day}`:""}</Text><View style={styles.track}><View style={[styles.fill,{width:`${utilization}%`}]}/></View><Text style={styles.itemMeta}>{utilization}% utilization · {money(balance,currency)} of {money(card.credit_limit_minor,currency)}</Text></View></View>})}
        {currencyCards.length===0&&<Empty title="No cards configured"detail="Add a credit-card account to begin tracking its ledger balance and limit."action="Add account"onPress={()=>router.push("/(tabs)/accounts")}/>}
        <Text style={styles.disclaimer}>Balances use your posted ledger, not issuer statements. Statement balances and minimum payments are not available.</Text>
      </View>}
      {section==="loans"&&<><View style={styles.metrics}><Metric label="Tracked loans"value={String(currencyLoans.length)}/><Metric label="Current outstanding"value={money(outstanding,currency)}/><Metric label="Scheduled installments"value={String(visibleInstallments.filter(item=>item.status==="scheduled"||item.status==="partial").length)}/></View><View style={styles.panel}><View style={styles.panelHeader}><View><Text style={styles.eyebrow}>REPAYMENT</Text><Text style={styles.panelTitle}>Loan portfolio</Text></View></View>{currencyLoans.map(loan=>{const balance=Math.max(0,accounts.find(item=>item.id===loan.account_id)?.balanceMinor??0);const paid=Math.max(0,loan.original_principal_minor-balance);const progress=loan.original_principal_minor?Math.min(100,Math.round(paid/loan.original_principal_minor*100)):0;return <View style={styles.loanItem}key={loan.id}><View style={styles.itemIcon}><Ionicons name="trending-down-outline"size={18}color={colors.accent}/></View><View style={styles.itemMain}><Text style={styles.itemTitle}>{loan.lender_name}</Text><Text style={styles.itemMeta}>{loan.loan_type} · {loan.interest_rate}% · {loan.tenure_months?`${loan.tenure_months} months`:"tenure not set"}</Text><View style={styles.track}><View style={[styles.fill,{width:`${progress}%`}]}/></View><Text style={styles.itemMeta}>{progress}% principal repaid · {money(balance,currency)} remaining</Text></View></View>})}{currencyLoans.length===0&&<Empty title="No loans configured"detail="Add a loan account to track its balance and installments."action="Add account"onPress={()=>router.push("/(tabs)/accounts")}/>}</View><View style={styles.panel}><Text style={styles.eyebrow}>INSTALLMENT SCHEDULE</Text><Text style={styles.panelTitle}>Upcoming and past installments</Text>{visibleInstallments.slice(0,12).map(item=><View style={styles.scheduleRow}key={item.id}><View style={styles.itemMain}><Text style={styles.itemTitle}>{item.lender_name} · #{item.installment_number}</Text><Text style={styles.itemMeta}>{item.due_date} · {item.status}</Text></View><Text style={styles.amount}>{money(item.total_minor-item.paid_minor,currency)}</Text></View>)}{visibleInstallments.length===0&&<Text style={styles.emptyText}>No installment schedule has been configured.</Text>}<Text style={styles.disclaimer}>Progress compares the ledger balance with original principal. Interest amortization and early repayments are not modeled.</Text></View></>}
      {section==="bills"&&<View style={styles.panel}><View style={styles.panelHeader}><View><Text style={styles.eyebrow}>NEXT 30 DAYS</Text><Text style={styles.panelTitle}>Upcoming payments</Text></View><Text style={styles.count}>{currencyReminders.length}</Text></View><Text style={styles.disclaimer}>Credit-card amounts are ledger-balance estimates, not issuer statement or minimum due amounts. Reminder actions and push notifications are not available.</Text>{currencyReminders.map(item=><View style={styles.scheduleRow}key={`${item.type}-${item.id}`}><View style={styles.dateBadge}><Text style={styles.dateDay}>{new Date(`${item.dueDate}T00:00:00`).getDate()}</Text><Text style={styles.dateMonth}>{new Date(`${item.dueDate}T00:00:00`).toLocaleDateString("en-IN",{month:"short"})}</Text></View><View style={styles.itemMain}><Text style={styles.itemTitle}>{item.title}</Text><Text style={styles.itemMeta}>{item.accountName} · {item.dueDate} · {item.type.replace("_"," ")}</Text></View><Text style={styles.amount}>{money(item.amountMinor,item.currency)}</Text></View>)}{currencyReminders.length===0&&<Empty title="You're all caught up"detail="No scheduled payments are due in the next 30 days."/>}</View>}
      {section==="insights"&&<View style={styles.panel}><Text style={styles.eyebrow}>FROM POSTED ACTIVITY</Text><Text style={styles.panelTitle}>Financial insights</Text><Text style={styles.disclaimer}>Deterministic signals from actual posted transactions and budgets. These are not AI-generated advice or forecasts.</Text>{insights.map((item,index)=><View style={styles.insight}key={`${item.type}-${index}`}><View style={[styles.severity,item.severity==="warning"&&styles.severityWarning]}><Ionicons name={item.severity==="warning"?"alert-outline":"sparkles-outline"}size={17}color={item.severity==="warning"?colors.warning:colors.accent}/></View><View style={styles.itemMain}><Text style={styles.itemTitle}>{item.title}</Text><Text style={styles.itemMeta}>{item.description}</Text></View></View>)}{insights.length===0&&<Empty title="No insights available"detail="Posted activity and active budgets will surface data-backed signals here."/>}</View>}
    </>}
  </ScrollView></SafeAreaView>;
}

function Metric({label,value}:{label:string;value:string}){const styles=useFinovaStyles(theme=>adaptThemeColors(baseStyles,theme));return <View style={styles.metric}><Text style={styles.itemMeta}>{label}</Text><Text style={styles.metricValue}>{value}</Text></View>}
function Empty({title,detail,action,onPress}:{title:string;detail:string;action?:string;onPress?:()=>void}){const styles=useFinovaStyles(theme=>adaptThemeColors(baseStyles,theme));return <View style={styles.empty}><Text style={styles.itemTitle}>{title}</Text><Text style={styles.emptyText}>{detail}</Text>{action&&onPress&&<Pressable style={styles.action}onPress={onPress}><Text style={styles.actionText}>{action}</Text></Pressable>}</View>}

const baseStyles=StyleSheet.create({
  safe:{flex:1,backgroundColor:"#090c14"},content:{padding:20,paddingBottom:36},header:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",marginBottom:18},eyebrow:{color:"#8994aa",fontSize:9,fontWeight:"900",letterSpacing:1.4},title:{color:"#eef3ff",fontSize:29,fontWeight:"900",letterSpacing:-.8,marginTop:4},subtitle:{color:"#8994aa",fontSize:11,marginTop:4},backButton:{width:42,height:42,borderWidth:1,borderColor:"#263247",borderRadius:14,backgroundColor:"#111827",alignItems:"center",justifyContent:"center"},
  tabs:{gap:8,paddingBottom:15},tab:{minHeight:40,flexDirection:"row",alignItems:"center",gap:7,paddingHorizontal:13,borderWidth:1,borderColor:"#1d2638",borderRadius:13,backgroundColor:"#111827"},tabSelected:{borderColor:"#55c5a1",backgroundColor:"#18352f"},tabText:{color:"#8994aa",fontSize:10,fontWeight:"800"},tabTextSelected:{color:"#55c5a1"},
  error:{color:"#ff8c93",backgroundColor:"#3a2028",padding:11,borderRadius:11,marginBottom:12,fontSize:11},panel:{padding:16,marginBottom:13,borderWidth:1,borderColor:"#1d2638",borderRadius:19,backgroundColor:"#111827"},panelHeader:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",marginBottom:9},panelTitle:{color:"#eef3ff",fontSize:16,fontWeight:"900",marginTop:4},count:{color:"#55c5a1",fontSize:12,fontWeight:"900"},
  item:{flexDirection:"row",alignItems:"flex-start",gap:11,paddingVertical:13,borderTopWidth:1,borderTopColor:"#20293a"},loanItem:{flexDirection:"row",alignItems:"flex-start",gap:11,paddingVertical:13,borderTopWidth:1,borderTopColor:"#20293a"},itemIcon:{width:38,height:38,borderRadius:13,backgroundColor:"#18352f",alignItems:"center",justifyContent:"center"},itemMain:{flex:1},itemTitle:{color:"#eef3ff",fontSize:12,fontWeight:"800"},itemMeta:{color:"#8994aa",fontSize:9,lineHeight:15,marginTop:4},track:{height:6,borderRadius:8,backgroundColor:"#20293a",overflow:"hidden",marginTop:10},fill:{height:6,borderRadius:8,backgroundColor:"#55c5a1"},disclaimer:{color:"#8994aa",fontSize:9,lineHeight:15,marginTop:10},
  metrics:{flexDirection:"row",flexWrap:"wrap",gap:8,marginBottom:12},metric:{flexGrow:1,minWidth:"30%",padding:12,borderWidth:1,borderColor:"#1d2638",borderRadius:15,backgroundColor:"#111827"},metricValue:{color:"#eef3ff",fontSize:13,fontWeight:"900",marginTop:7},scheduleRow:{minHeight:58,flexDirection:"row",alignItems:"center",gap:10,paddingVertical:9,borderTopWidth:1,borderTopColor:"#20293a"},dateBadge:{width:38,height:42,borderRadius:12,backgroundColor:"#18352f",alignItems:"center",justifyContent:"center"},dateDay:{color:"#eef3ff",fontSize:14,fontWeight:"900"},dateMonth:{color:"#55c5a1",fontSize:8,fontWeight:"800"},amount:{color:"#eef3ff",fontSize:10,fontWeight:"900",maxWidth:100,textAlign:"right"},
  insight:{flexDirection:"row",gap:11,paddingVertical:14,borderTopWidth:1,borderTopColor:"#20293a"},severity:{width:34,height:34,borderRadius:11,backgroundColor:"#18352f",alignItems:"center",justifyContent:"center"},severityWarning:{backgroundColor:"#3a3020"},empty:{alignItems:"center",gap:8,padding:22},emptyText:{color:"#8994aa",fontSize:10,lineHeight:16,textAlign:"center"},muted:{color:"#8994aa",fontSize:10},action:{marginTop:3,paddingHorizontal:15,paddingVertical:10,borderRadius:11,backgroundColor:"#55c5a1"},actionText:{color:"#09110f",fontSize:10,fontWeight:"900"}
});
