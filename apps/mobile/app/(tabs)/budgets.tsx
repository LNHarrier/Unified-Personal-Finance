import {useCallback,useState}from "react";
import {AppState,Pressable,SafeAreaView,ScrollView,StyleSheet,Text,TextInput,View}from "react-native";
import {useFocusEffect}from "expo-router";
import * as SecureStore from "expo-secure-store";
import {adaptThemeColors,useFinovaStyles,useFinovaTheme}from "../../src/theme";
import {DonutChart}from "../../src/Charts";

const API_URL=process.env.EXPO_PUBLIC_API_URL??"https://unified-personal-finance.onrender.com";
const money=(minor:number,currency="INR")=>new Intl.NumberFormat("en-IN",{style:"currency",currency,maximumFractionDigits:2}).format(minor/100);
type Budget={id:string;name:string;period_type:string;start_date:string;end_date:string;spent_minor:number;total_limit_minor:number;currency:string};
const today=new Date();
const monthStart=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}-01`;
const monthEnd=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}-${String(new Date(today.getFullYear(),today.getMonth()+1,0).getDate()).padStart(2,"0")}`;

export default function Budgets(){
 const {colors}=useFinovaTheme();
 const styles=useFinovaStyles(theme=>adaptThemeColors(baseStyles,theme));
 const [items,setItems]=useState<Budget[]>([]);
 const [currency,setCurrency]=useState("INR");
 const [error,setError]=useState("");
 const [loading,setLoading]=useState(true);
 const [busy,setBusy]=useState(false);
 const [formOpen,setFormOpen]=useState(false);
 const [name,setName]=useState("");
 const [amount,setAmount]=useState("");
 const [startDate,setStartDate]=useState(monthStart);
 const [endDate,setEndDate]=useState(monthEnd);
 const refresh=useCallback(async()=>{
  const token=await SecureStore.getItemAsync("finova_token");
  if(!token)throw new Error("Sign in again to view your budgets.");
  const headers={Authorization:`Bearer ${token}`};
  const [summaryResponse,budgetResponse]=await Promise.all([
   fetch(`${API_URL}/api/v1/reports/summary`,{headers}),
   fetch(`${API_URL}/api/v1/budgets`,{headers})
  ]);
  const [summary,budgetData]=await Promise.all([summaryResponse.json(),budgetResponse.json()]);
  if(!summaryResponse.ok||!budgetResponse.ok)throw new Error((summary as {message?:string}).message||(budgetData as {message?:string}).message||"Could not load budgets.");
  setCurrency((summary as {currency:string}).currency);
  setItems((budgetData as {items:Budget[]}).items);
  setError("");
 },[]);
 useFocusEffect(useCallback(()=>{
  let active=true;
  const load=()=>{void refresh().catch(cause=>{if(active)setError(cause instanceof Error?cause.message:"Could not load budgets.")}).finally(()=>{if(active)setLoading(false)})};
  load();
  const interval=setInterval(()=>{if(AppState.currentState==="active")load()},120_000);
  const subscription=AppState.addEventListener("change",state=>{if(state==="active")load()});
  return ()=>{active=false;clearInterval(interval);subscription.remove()};
 },[refresh]));
 const currentItems=items.filter(item=>item.currency.toUpperCase()===currency.toUpperCase());
 const limit=currentItems.reduce((total,item)=>total+item.total_limit_minor,0);
 const spent=currentItems.reduce((total,item)=>total+item.spent_minor,0);
 const remaining=limit-spent;
 const createBudget=async()=>{
  if(busy)return;
  const amountMinor=Math.round(Number(amount)*100);
  if(!name.trim()){setError("Enter a name for this budget.");return}
  if(!Number.isSafeInteger(amountMinor)||amountMinor<=0){setError("Enter a budget limit greater than zero.");return}
  if(!/^\d{4}-\d{2}-\d{2}$/.test(startDate)||!/^\d{4}-\d{2}-\d{2}$/.test(endDate)||startDate>endDate){setError("Enter valid dates, with the start date no later than the end date.");return}
  setBusy(true);setError("");
  try{
   const token=await SecureStore.getItemAsync("finova_token");
   if(!token)throw new Error("Sign in again before creating a budget.");
   const response=await fetch(`${API_URL}/api/v1/budgets`,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({name:name.trim(),periodType:"monthly",startDate,endDate,totalLimitMinor:amountMinor,currency,categoryAllocations:[]})});
   const body=await response.json();
   if(!response.ok)throw new Error(body.message??"Could not create this budget.");
   setName("");setAmount("");setFormOpen(false);
   await refresh();
  }catch(cause){setError(cause instanceof Error?cause.message:"Could not create this budget.")}
  finally{setBusy(false)}
 };
 const palette=[colors.accent,colors.blue,colors.negative,colors.warning,"#9a75c7","#4b9bb1"];
 return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.content}keyboardShouldPersistTaps="handled">
  <View style={styles.header}><View><Text style={styles.eyebrow}>PLAN WITH PURPOSE</Text><Text style={styles.title}>Budgets</Text><Text style={styles.subtitle}>Actual spending against your limits.</Text></View><Pressable style={styles.addButton}onPress={()=>{setError("");setFormOpen(value=>!value)}}accessibilityRole="button"accessibilityLabel={formOpen?"Close budget form":"Create a budget"}><Text style={styles.addText}>{formOpen?"×":"+"}</Text></Pressable></View>
  {error&&<Text style={styles.error}accessibilityRole="alert">{error}</Text>}
  {formOpen&&<View style={styles.form}><Text style={styles.panelTitle}>Create a monthly budget</Text><Text style={styles.note}>This creates an overall spending limit. Category-specific allocations are not available in the current API.</Text><TextInput accessibilityLabel="Budget name"placeholder="Budget name"placeholderTextColor={colors.subtle}value={name}onChangeText={setName}style={styles.input}/><TextInput accessibilityLabel="Budget limit"placeholder={`Limit (${currency})`}placeholderTextColor={colors.subtle}value={amount}onChangeText={setAmount}keyboardType="decimal-pad"style={styles.input}/><TextInput accessibilityLabel="Start date"placeholder="Start date (YYYY-MM-DD)"placeholderTextColor={colors.subtle}value={startDate}onChangeText={setStartDate}style={styles.input}/><TextInput accessibilityLabel="End date"placeholder="End date (YYYY-MM-DD)"placeholderTextColor={colors.subtle}value={endDate}onChangeText={setEndDate}style={styles.input}/><Pressable style={[styles.primary,busy&&styles.disabled]}onPress={()=>void createBudget()}disabled={busy}><Text style={styles.primaryText}>{busy?"Creating…":"Create budget"}</Text></Pressable></View>}
  {loading?<View style={styles.empty}><Text style={styles.emptyText}>Loading budgets…</Text></View>:<>
   <View style={styles.metrics}><Metric label="Planned"amount={money(limit,currency)}/><Metric label="Spent"amount={money(spent,currency)}/><Metric label="Remaining"amount={money(remaining,currency)}negative={remaining<0}/></View>
   <View style={styles.panel}><View style={styles.panelHeader}><View><Text style={styles.eyebrow}>OVERALL PLAN</Text><Text style={styles.panelTitle}>Budget utilization</Text></View><Text style={styles.panelTotal}>{limit?`${Math.round(spent/limit*100)}%`:"—"}</Text></View><DonutChart items={[{label:"Spent",value:Math.min(spent,limit),color:colors.negative},{label:"Remaining",value:Math.max(0,limit-spent),color:colors.accent}]}total={limit}format={value=>money(value,currency)}colors={colors}/><Text style={styles.note}>{spent>limit?`${money(spent-limit,currency)} over the combined plan.`:"Combined view of budgets in your default currency."}</Text></View>
   <View style={styles.panel}><View style={styles.panelHeader}><View><Text style={styles.eyebrow}>PLAN VS ACTUAL</Text><Text style={styles.panelTitle}>Budget breakdown</Text></View><Text style={styles.panelTotal}>{currentItems.length}</Text></View>
    {currentItems.map(item=>{const usage=item.total_limit_minor?Math.round(item.spent_minor/item.total_limit_minor*100):0;const balance=item.total_limit_minor-item.spent_minor;return <View style={styles.budgetCard}key={item.id}><View style={styles.cardHeader}><View style={styles.cardHeadText}><Text style={styles.name}>{item.name}</Text><Text style={styles.type}>{item.period_type} · {item.start_date} to {item.end_date}</Text></View><Text style={[styles.health,usage>=100?styles.over:usage>=80?styles.watch:styles.onTrack]}>{usage>=100?"Over":usage>=80?"Near limit":"On track"}</Text></View><View style={styles.cardTotals}><View><Text style={styles.type}>Spent</Text><Text style={styles.spent}>{money(item.spent_minor,currency)}</Text></View><View style={styles.right}><Text style={styles.type}>Remaining</Text><Text style={[styles.spent,balance<0&&styles.negative]}>{money(balance,currency)}</Text></View></View><View style={styles.track}><View style={[styles.fill,{backgroundColor:palette[currentItems.indexOf(item)%palette.length],width:`${Math.min(100,Math.max(0,usage))}%`}]}/></View><Text style={styles.limitText}>{money(item.total_limit_minor,currency)} planned · {usage}% used</Text></View>})}
    {!currentItems.length&&<View style={styles.empty}><Text style={styles.emptyTitle}>No budgets yet</Text><Text style={styles.emptyText}>Create a spending plan in {currency} to track your progress.</Text><Pressable style={styles.secondary}onPress={()=>setFormOpen(true)}><Text style={styles.secondaryText}>Create your first budget</Text></Pressable></View>}
   </View>
   <Text style={styles.disclaimer}>Spending totals include posted expenses during each budget's date range. The backend does not yet return category-specific allocations or forecasted spend.</Text>
  </>}
 </ScrollView></SafeAreaView>
}

function Metric({label,amount,negative}:{label:string;amount:string;negative?:boolean}){const styles=useFinovaStyles(theme=>adaptThemeColors(baseStyles,theme));return <View style={styles.metric}><Text style={styles.metricLabel}>{label}</Text><Text style={[styles.metricAmount,negative&&styles.negative]}>{amount}</Text></View>}

const baseStyles=StyleSheet.create({
 safe:{flex:1,backgroundColor:"#090c14"},content:{padding:20,paddingBottom:36},header:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",marginBottom:17},eyebrow:{color:"#8994aa",fontSize:9,fontWeight:"900",letterSpacing:1.3},title:{color:"#eef3ff",fontSize:29,fontWeight:"900",letterSpacing:-.8,marginTop:4},subtitle:{color:"#8994aa",fontSize:11,marginTop:4},addButton:{width:42,height:42,borderRadius:14,backgroundColor:"#55c5a1",alignItems:"center",justifyContent:"center"},addText:{color:"#09110f",fontSize:24,fontWeight:"700",lineHeight:27},
 error:{color:"#ff8c93",backgroundColor:"#3a2028",padding:10,borderRadius:10,marginBottom:12,fontSize:11},form:{padding:15,marginBottom:13,gap:10,borderWidth:1,borderColor:"#1d2638",borderRadius:17,backgroundColor:"#111827"},panel:{padding:15,marginBottom:13,borderWidth:1,borderColor:"#1d2638",borderRadius:18,backgroundColor:"#111827"},panelHeader:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",marginBottom:10},panelTitle:{color:"#eef3ff",fontSize:15,fontWeight:"900",marginTop:4},panelTotal:{color:"#55c5a1",fontSize:12,fontWeight:"900"},note:{color:"#8994aa",fontSize:9,lineHeight:15,marginTop:7},input:{minHeight:43,borderWidth:1,borderColor:"#263247",borderRadius:11,paddingHorizontal:11,backgroundColor:"#0d1421",color:"#eef3ff",fontSize:11},primary:{minHeight:42,borderRadius:11,backgroundColor:"#55c5a1",alignItems:"center",justifyContent:"center"},primaryText:{color:"#09110f",fontSize:11,fontWeight:"900"},disabled:{opacity:.55},
 metrics:{flexDirection:"row",gap:8,marginBottom:13},metric:{flex:1,padding:11,borderWidth:1,borderColor:"#1d2638",borderRadius:14,backgroundColor:"#111827"},metricLabel:{color:"#8994aa",fontSize:9},metricAmount:{color:"#eef3ff",fontSize:12,fontWeight:"900",marginTop:7},negative:{color:"#ff8c93"},
 budgetCard:{paddingVertical:13,borderTopWidth:1,borderTopColor:"#20293a"},cardHeader:{flexDirection:"row",alignItems:"flex-start",justifyContent:"space-between",gap:8},cardHeadText:{flex:1},name:{color:"#eef3ff",fontSize:12,fontWeight:"900"},type:{color:"#8994aa",fontSize:9,marginTop:4},health:{fontSize:9,fontWeight:"900"},onTrack:{color:"#9ce8c0"},watch:{color:"#f0b45a"},over:{color:"#ff8c93"},cardTotals:{flexDirection:"row",justifyContent:"space-between",marginTop:12},right:{alignItems:"flex-end"},spent:{color:"#eef3ff",fontSize:12,fontWeight:"800",marginTop:4},track:{height:7,borderRadius:8,backgroundColor:"#20293a",overflow:"hidden",marginTop:10},fill:{height:7,borderRadius:8},limitText:{color:"#8994aa",fontSize:9,marginTop:6},
 empty:{alignItems:"center",gap:8,padding:19},emptyTitle:{color:"#eef3ff",fontSize:13,fontWeight:"900"},emptyText:{color:"#8994aa",fontSize:10,lineHeight:16,textAlign:"center"},secondary:{marginTop:3,paddingHorizontal:15,paddingVertical:10,borderRadius:11,backgroundColor:"#20293a"},secondaryText:{color:"#eef3ff",fontSize:10,fontWeight:"800"},disclaimer:{color:"#8994aa",fontSize:9,lineHeight:15,marginVertical:4}
});
