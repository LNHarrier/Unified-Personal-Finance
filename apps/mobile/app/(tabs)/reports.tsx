import {useCallback,useState}from "react";
import {AppState,Pressable,SafeAreaView,ScrollView,StyleSheet,Text,View}from "react-native";
import {useFocusEffect}from "expo-router";
import * as SecureStore from "expo-secure-store";
import {adaptThemeColors,useFinovaStyles,useFinovaTheme}from "../../src/theme";
import {CashFlowChart,DailySpendChart,DonutChart,NetWorthChart,type FinanceTrend,type DailySpend}from "../../src/Charts";

const API_URL=process.env.EXPO_PUBLIC_API_URL??"https://unified-personal-finance.onrender.com";
const money=(minor:number,currency="INR")=>new Intl.NumberFormat("en-IN",{style:"currency",currency,maximumFractionDigits:2}).format(minor/100);
const dateKey=(date:Date)=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
type Summary={incomeMinor:number;expenseMinor:number;assetsMinor:number;liabilitiesMinor:number;netWorthMinor:number;currency:string};
type CategorySpend={category_name:string;amount_minor:number;currency:string;transaction_count:number};
type Range="current"|"previous";

export default function Reports(){
  const {colors}=useFinovaTheme();
  const styles=useFinovaStyles(theme=>adaptThemeColors(baseStyles,theme));
  const [range,setRange]=useState<Range>("current");
  const [summary,setSummary]=useState<Summary>({incomeMinor:0,expenseMinor:0,assetsMinor:0,liabilitiesMinor:0,netWorthMinor:0,currency:"INR"});
  const [categories,setCategories]=useState<CategorySpend[]>([]);
  const [trends,setTrends]=useState<FinanceTrend[]>([]);
  const [daily,setDaily]=useState<DailySpend[]>([]);
  const [selectedCategory,setSelectedCategory]=useState<string|null>(null);
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(true);
  const now=new Date();
  const from=range==="current"?`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-01`:dateKey(new Date(now.getFullYear(),now.getMonth()-1,1));
  const to=range==="current"?dateKey(now):dateKey(new Date(now.getFullYear(),now.getMonth(),0));
  const refresh=useCallback(async()=>{
    const token=await SecureStore.getItemAsync("finova_token");
    if(!token)throw new Error("Sign in again to view your reports.");
    const headers={Authorization:`Bearer ${token}`},query=new URLSearchParams({from,to}).toString();
    const [summaryResponse,categoriesResponse,trendsResponse]=await Promise.all([
      fetch(`${API_URL}/api/v1/reports/summary?${query}`,{headers}),
      fetch(`${API_URL}/api/v1/reports/categories?${query}`,{headers}),
      fetch(`${API_URL}/api/v1/reports/trends?months=12`,{headers})
    ]);
    const [summaryBody,categoryBody,trendsBody]=await Promise.all([summaryResponse.json(),categoriesResponse.json(),trendsResponse.json()]);
    if(!summaryResponse.ok||!categoriesResponse.ok||!trendsResponse.ok)throw new Error(summaryBody.message??categoryBody.message??trendsBody.message??"Could not load reports.");
    setSummary(summaryBody as Summary);
    setCategories((categoryBody as {items:CategorySpend[]}).items);
    const trendData=trendsBody as {items:FinanceTrend[];dailyItems:DailySpend[]};
    setTrends(trendData.items);setDaily(trendData.dailyItems);setError("");
  },[from,to]);
  useFocusEffect(useCallback(()=>{
    let active=true;
    const load=()=>{void refresh().catch(cause=>{if(active)setError(cause instanceof Error?cause.message:"Could not load reports.")}).finally(()=>{if(active)setLoading(false)})};
    load();
    const interval=setInterval(()=>{if(AppState.currentState==="active")load()},120_000);
    const subscription=AppState.addEventListener("change",state=>{if(state==="active")load()});
    return()=>{active=false;clearInterval(interval);subscription.remove()};
  },[refresh]));
  const palette=[colors.accent,colors.blue,colors.negative,colors.warning,"#9a75c7","#4b9bb1"];
  const currencyCategories=categories.filter(item=>item.currency.toUpperCase()===summary.currency.toUpperCase()).sort((left,right)=>right.amount_minor-left.amount_minor);
  const categoryTotal=currencyCategories.reduce((total,item)=>total+item.amount_minor,0);
  const cashflow=summary.incomeMinor-summary.expenseMinor;
  const savingsRate=summary.incomeMinor?Math.round(cashflow/summary.incomeMinor*100):null;
  return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.content}>
    <View style={styles.header}><View><Text style={styles.eyebrow}>YOUR FINANCES</Text><Text style={styles.title}>Reports</Text><Text style={styles.subtitle}>Actual posted activity and ledger history.</Text></View></View>
    <View style={styles.rangeTabs}>{(["current","previous"]as const).map(item=><Pressable key={item}style={[styles.rangeTab,range===item&&styles.rangeTabActive]}onPress={()=>{setLoading(true);setSelectedCategory(null);setRange(item)}}accessibilityRole="radio"accessibilityState={{checked:range===item}}><Text style={[styles.rangeText,range===item&&styles.rangeTextActive]}>{item==="current"?"This month":"Last month"}</Text></Pressable>)}</View>
    {error&&<Text style={styles.error}>{error}</Text>}
    {loading?<View style={styles.empty}><Text style={styles.emptyText}>Loading report…</Text></View>:<>
      <View style={styles.metrics}>
        <View style={styles.metric}><Text style={styles.metricLabel}>Income</Text><Text style={[styles.metricValue,styles.positive]}>{money(summary.incomeMinor,summary.currency)}</Text></View>
        <View style={styles.metric}><Text style={styles.metricLabel}>Expenses</Text><Text style={[styles.metricValue,styles.negative]}>{money(summary.expenseMinor,summary.currency)}</Text></View>
        <View style={styles.metric}><Text style={styles.metricLabel}>Net cash flow</Text><Text style={[styles.metricValue,cashflow<0&&styles.negative]}>{money(cashflow,summary.currency)}</Text></View>
        <View style={styles.metric}><Text style={styles.metricLabel}>Savings rate</Text><Text style={styles.metricValue}>{savingsRate===null?"—":`${savingsRate}%`}</Text></View>
        <View style={styles.metric}><Text style={styles.metricLabel}>Current net worth</Text><Text style={styles.metricValue}>{money(summary.netWorthMinor,summary.currency)}</Text></View>
      </View>
      <View style={styles.panel}><Text style={styles.panelEyebrow}>12-MONTH VIEW</Text><Text style={styles.panelTitle}>Income vs. expenses</Text><CashFlowChart items={trends}currency={summary.currency}format={money}colors={colors}/></View>
      <View style={styles.panel}>
        <View style={styles.categoryHeader}><View><Text style={styles.panelEyebrow}>SPENDING MIX</Text><Text style={styles.panelTitle}>By category</Text></View><Text style={styles.categoryTotal}>{money(categoryTotal,summary.currency)}</Text></View>
        <DonutChart items={currencyCategories.map((item,index)=>({label:item.category_name,value:item.amount_minor,color:palette[index%palette.length]!}))}total={categoryTotal}format={value=>money(value,summary.currency)}colors={colors}onSelect={label=>setSelectedCategory(current=>current===label?null:label)}/>
        {selectedCategory&&<Text style={styles.categoryDetail}>{currencyCategories.find(item=>item.category_name===selectedCategory)?.transaction_count??0} transactions · {categoryTotal?Math.round((currencyCategories.find(item=>item.category_name===selectedCategory)?.amount_minor??0)/categoryTotal*100):0}% of categorized spending</Text>}
      </View>
      <View style={styles.panel}><Text style={styles.panelEyebrow}>LAST 30 DAYS</Text><Text style={styles.panelTitle}>Daily spending</Text><DailySpendChart items={daily}currency={summary.currency}format={money}colors={colors}/></View>
      <View style={styles.panel}><Text style={styles.panelEyebrow}>LEDGER HISTORY</Text><Text style={styles.panelTitle}>Net-worth progression</Text><NetWorthChart items={trends}currency={summary.currency}format={money}colors={colors}/></View>
      <Text style={styles.disclaimer}>Historical balances are reconstructed from posted ledger entries. No estimates or sample financial values are shown.</Text>
    </>}
  </ScrollView></SafeAreaView>;
}

const baseStyles=StyleSheet.create({
  safe:{flex:1,backgroundColor:"#090c14"},content:{padding:20,paddingBottom:36},header:{marginBottom:17},eyebrow:{color:"#8994aa",fontSize:9,fontWeight:"900",letterSpacing:1.4},title:{color:"#eef3ff",fontSize:29,fontWeight:"900",letterSpacing:-.8,marginTop:4},subtitle:{color:"#8994aa",fontSize:11,marginTop:4},
  rangeTabs:{flexDirection:"row",gap:8,marginBottom:16},rangeTab:{minHeight:38,justifyContent:"center",paddingHorizontal:14,borderWidth:1,borderColor:"#1d2638",borderRadius:12,backgroundColor:"#111827"},rangeTabActive:{borderColor:"#55c5a1",backgroundColor:"#18352f"},rangeText:{color:"#8994aa",fontSize:10,fontWeight:"700"},rangeTextActive:{color:"#55c5a1"},
  error:{color:"#ff8c93",backgroundColor:"#3a2028",padding:10,borderRadius:10,marginBottom:12,fontSize:11},metrics:{flexDirection:"row",flexWrap:"wrap",gap:9,marginBottom:14},metric:{flexGrow:1,minWidth:"30%",padding:12,borderWidth:1,borderColor:"#1d2638",borderRadius:15,backgroundColor:"#111827"},metricLabel:{color:"#8994aa",fontSize:9},metricValue:{color:"#eef3ff",fontSize:12,fontWeight:"900",marginTop:7},positive:{color:"#9ce8c0"},negative:{color:"#ff8c93"},
  panel:{padding:16,marginBottom:14,borderWidth:1,borderColor:"#1d2638",borderRadius:18,backgroundColor:"#111827"},panelEyebrow:{color:"#8994aa",fontSize:9,fontWeight:"900",letterSpacing:1.2},panelTitle:{color:"#eef3ff",fontSize:15,fontWeight:"800",marginTop:4,marginBottom:12},
  categoryHeader:{flexDirection:"row",justifyContent:"space-between",alignItems:"flex-end",marginBottom:13},categoryTotal:{color:"#eef3ff",fontSize:13,fontWeight:"900"},categoryDetail:{color:"#8994aa",fontSize:10,marginTop:8},empty:{alignItems:"center",padding:18},emptyText:{color:"#8994aa",fontSize:10},disclaimer:{color:"#8994aa",fontSize:9,lineHeight:15,marginBottom:12}
});
