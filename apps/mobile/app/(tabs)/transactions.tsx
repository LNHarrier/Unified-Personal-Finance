import {useCallback,useMemo,useState}from "react";
import {Alert,AppState,Pressable,SafeAreaView,ScrollView,StyleSheet,Text,TextInput,View}from "react-native";
import {Ionicons}from "@expo/vector-icons";
import {router,useFocusEffect}from "expo-router";
import * as SecureStore from "expo-secure-store";
import {adaptThemeColors,useFinovaStyles,useFinovaTheme}from "../../src/theme";

const API_URL=process.env.EXPO_PUBLIC_API_URL??"https://unified-personal-finance.onrender.com";
const money=(minor:number,currency="INR")=>new Intl.NumberFormat("en-IN",{style:"currency",currency,maximumFractionDigits:2}).format(minor/100);
type Transaction={id:string;transaction_type:string;amount_minor:number;currency:string;description?:string;transaction_at:string;account_name:string;category_name?:string;status:string};
type Filter="all"|"expense"|"income";
type DateRange="all"|"month"|"30days";
type SortOrder="recent"|"oldest"|"largest";
const mark=(value:string)=>value.trim().split(/\s+/).slice(0,2).map(part=>part[0]).join("").toUpperCase()||"₹";
const monthKey=(date:Date)=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}`;

export default function Transactions(){
  const {colors}=useFinovaTheme();
  const styles=useFinovaStyles(theme=>adaptThemeColors(baseStyles,theme));
  const [items,setItems]=useState<Transaction[]>([]);
  const [query,setQuery]=useState("");
  const [filter,setFilter]=useState<Filter>("all");
  const [dateRange,setDateRange]=useState<DateRange>("all");
  const [sortOrder,setSortOrder]=useState<SortOrder>("recent");
  const [accountFilter,setAccountFilter]=useState("");
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(true);
  const refresh=useCallback(async()=>{
    const token=await SecureStore.getItemAsync("finova_token");
    if(!token)throw new Error("Sign in again to view your transactions.");
    const response=await fetch(`${API_URL}/api/v1/transactions`,{headers:{Authorization:`Bearer ${token}`}});
    const body=await response.json();
    if(!response.ok)throw new Error(body.message??"Could not refresh transactions.");
    setItems((body as {items:Transaction[]}).items);
    setError("");
  },[]);
  useFocusEffect(useCallback(()=>{
    let active=true;
    const load=()=>{void refresh().catch(cause=>{if(active)setError(cause instanceof Error?cause.message:"Could not load transactions.")}).finally(()=>{if(active)setLoading(false)})};
    load();
    const interval=setInterval(()=>{if(AppState.currentState==="active")load()},120_000);
    const subscription=AppState.addEventListener("change",state=>{if(state==="active")load()});
    return()=>{active=false;clearInterval(interval);subscription.remove()};
  },[refresh]));
  const filtered=useMemo(()=>items.filter(item=>
    (filter==="all"||item.transaction_type===filter)&&
    (!accountFilter||item.account_name===accountFilter)&&
    (dateRange==="all"||(dateRange==="month"?monthKey(new Date(item.transaction_at))===monthKey(new Date()):Date.parse(item.transaction_at)>=Date.now()-30*24*60*60*1000))&&
    (!query||`${item.description??""} ${item.category_name??""} ${item.account_name}`.toLowerCase().includes(query.trim().toLowerCase()))
  ).sort((left,right)=>sortOrder==="oldest"?Date.parse(left.transaction_at)-Date.parse(right.transaction_at):sortOrder==="largest"?left.currency.localeCompare(right.currency)||right.amount_minor-left.amount_minor:Date.parse(right.transaction_at)-Date.parse(left.transaction_at)),[accountFilter,dateRange,filter,items,query,sortOrder]);
  const accounts=useMemo(()=>[...new Set(items.map(item=>item.account_name))].sort(),[items]);
  const openDetails=(item:Transaction)=>{
    Alert.alert(item.description||"Transaction details",`${item.transaction_type==="expense"?"Expense":"Income"} · ${money(item.amount_minor,item.currency)}\n\nAccount: ${item.account_name}\nCategory: ${item.category_name||"Uncategorized"}\nDate: ${new Date(item.transaction_at).toLocaleString("en-IN")}\nStatus: ${item.status}`);
  };
  return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.content}keyboardShouldPersistTaps="handled">
    <View style={styles.header}><View><Text style={styles.eyebrow}>YOUR MONEY</Text><Text style={styles.title}>Activity</Text><Text style={styles.subtitle}>Search and review your transaction history.</Text></View><Pressable style={styles.addButton}onPress={()=>router.push("/(tabs)/add")}accessibilityRole="button"accessibilityLabel="Add transaction"><Ionicons name="add"size={22}color={colors.accentText}/></Pressable></View>
    {error&&<Text style={styles.error}accessibilityRole="alert">{error}</Text>}
    <View style={styles.search}><Ionicons name="search-outline"size={17}color={colors.muted}/><TextInput accessibilityLabel="Search transactions"placeholder="Merchant, category, or account"placeholderTextColor={colors.subtle}value={query}onChangeText={setQuery}style={styles.searchInput}/>{query.length>0&&<Pressable onPress={()=>setQuery("")}accessibilityLabel="Clear search"><Ionicons name="close-circle"size={18}color={colors.muted}/></Pressable>}</View>
    <View style={styles.filters}>{(["all","expense","income"]as const).map(item=><Pressable key={item}style={[styles.filterChip,filter===item&&styles.filterChipActive]}onPress={()=>setFilter(item)}accessibilityRole="radio"accessibilityState={{checked:filter===item}}><Text style={[styles.filterText,filter===item&&styles.filterTextActive]}>{item==="all"?"All activity":item==="expense"?"Expenses":"Income"}</Text></Pressable>)}</View>
    <Text style={styles.filterLabel}>DATE RANGE</Text><View style={styles.filters}>{(["all","month","30days"]as const).map(item=><Pressable key={item}style={[styles.filterChip,dateRange===item&&styles.filterChipActive]}onPress={()=>setDateRange(item)}><Text style={[styles.filterText,dateRange===item&&styles.filterTextActive]}>{item==="all"?"Any time":item==="month"?"This month":"Last 30 days"}</Text></Pressable>)}</View>
    {accounts.length>1&&<><Text style={styles.filterLabel}>ACCOUNT</Text><View style={styles.accountFilters}><Pressable style={[styles.filterChip,accountFilter===""&&styles.filterChipActive]}onPress={()=>setAccountFilter("")}><Text style={[styles.filterText,accountFilter===""&&styles.filterTextActive]}>All accounts</Text></Pressable>{accounts.map(account=><Pressable key={account}style={[styles.filterChip,accountFilter===account&&styles.filterChipActive]}onPress={()=>setAccountFilter(account)}><Text style={[styles.filterText,accountFilter===account&&styles.filterTextActive]}>{account}</Text></Pressable>)}</View></>}
    <View style={styles.listHeader}><Text style={styles.listTitle}>{filtered.length} transaction{filtered.length===1?"":"s"}</Text><View style={styles.sortControls}>{(["recent","oldest","largest"]as const).map(item=><Pressable key={item}onPress={()=>setSortOrder(item)}accessibilityRole="radio"accessibilityState={{checked:sortOrder===item}}><Text style={[styles.sortText,sortOrder===item&&styles.sortActive]}>{item==="recent"?"Recent":item==="oldest"?"Oldest":"Largest by currency"}</Text></Pressable>)}</View></View>
    <View style={styles.activityCard}>{loading?<View style={styles.empty}><Text style={styles.emptyText}>Loading activity…</Text></View>:filtered.map((item,index)=><Pressable key={item.id}style={[styles.activityRow,index===filtered.length-1&&styles.lastRow]}onPress={()=>openDetails(item)}accessibilityRole="button"accessibilityLabel={`${item.description||item.transaction_type}, ${money(item.amount_minor,item.currency)}, ${item.transaction_type}, ${item.status}`}><View style={[styles.merchantIcon,item.transaction_type==="income"?styles.incomeIcon:item.transaction_type==="transfer"?styles.transferIcon:styles.expenseIcon]}><Text style={[styles.merchantText,item.transaction_type==="income"&&styles.positive]}>{mark(item.description||item.category_name||item.transaction_type)}</Text></View><View style={styles.activityText}><Text style={styles.activityName}numberOfLines={1}>{item.description||item.transaction_type}</Text><View style={styles.metaLine}><Text style={styles.activityMeta}numberOfLines={1}>{item.account_name} · {item.category_name||"Uncategorized"}</Text><Text style={styles.activityMeta}> · {new Date(item.transaction_at).toLocaleDateString("en-IN",{day:"numeric",month:"short"})}</Text></View><Text style={styles.status}>{item.status}</Text></View><Text style={[styles.amount,item.transaction_type==="income"&&styles.positive,item.transaction_type==="expense"&&styles.negative]}>{item.transaction_type==="expense"?"−":"+"}{money(item.amount_minor,item.currency)}</Text></Pressable>)}{!loading&&filtered.length===0&&<View style={styles.empty}><View style={styles.emptyIcon}><Ionicons name="search-outline"size={18}color={colors.accent}/></View><Text style={styles.emptyTitle}>{items.length?"No matching transactions":"No transactions yet"}</Text><Text style={styles.emptyText}>{items.length?"Try another search or filter.":"Add an entry to start building your history."}</Text>{items.length===0&&<Pressable style={styles.emptyAction}onPress={()=>router.push("/(tabs)/add")}><Text style={styles.emptyActionText}>Add transaction</Text></Pressable>}</View>}</View>
  </ScrollView></SafeAreaView>;
}

const baseStyles=StyleSheet.create({
  safe:{flex:1,backgroundColor:"#090c14"},content:{padding:20,paddingBottom:34},header:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",marginBottom:18},eyebrow:{color:"#8994aa",fontSize:9,fontWeight:"900",letterSpacing:1.4},title:{color:"#eef3ff",fontSize:29,fontWeight:"900",letterSpacing:-.8,marginTop:4},subtitle:{color:"#8994aa",fontSize:11,marginTop:4},addButton:{width:44,height:44,borderRadius:15,backgroundColor:"#55c5a1",alignItems:"center",justifyContent:"center"},
  error:{color:"#ff8c93",backgroundColor:"#3a2028",padding:10,borderRadius:10,marginBottom:12,fontSize:11},search:{minHeight:46,flexDirection:"row",alignItems:"center",gap:9,paddingHorizontal:12,borderWidth:1,borderColor:"#263247",borderRadius:13,backgroundColor:"#111827"},searchInput:{flex:1,color:"#eef3ff",paddingVertical:10,fontSize:12},filters:{flexDirection:"row",flexWrap:"wrap",gap:8,marginTop:8,marginBottom:14},filterLabel:{color:"#8994aa",fontSize:8,fontWeight:"900",letterSpacing:1.1,marginTop:3},accountFilters:{flexDirection:"row",flexWrap:"wrap",gap:7,marginTop:7,marginBottom:14},filterChip:{minHeight:35,justifyContent:"center",paddingHorizontal:11,borderRadius:12,backgroundColor:"#111827",borderWidth:1,borderColor:"#1d2638"},filterChipActive:{backgroundColor:"#17382f",borderColor:"#55c5a1"},filterText:{color:"#8994aa",fontSize:10,fontWeight:"700"},filterTextActive:{color:"#55c5a1"},listHeader:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",marginBottom:9},listTitle:{color:"#eef3ff",fontSize:14,fontWeight:"800"},sortControls:{flexDirection:"row",gap:8},sortText:{color:"#8994aa",fontSize:8,fontWeight:"700"},sortActive:{color:"#55c5a1"},
  activityCard:{paddingHorizontal:12,borderWidth:1,borderColor:"#1d2638",borderRadius:18,backgroundColor:"#111827"},activityRow:{minHeight:76,flexDirection:"row",alignItems:"center",gap:10,borderBottomWidth:1,borderBottomColor:"#20293a",paddingVertical:10},lastRow:{borderBottomWidth:0},merchantIcon:{width:38,height:38,borderRadius:19,backgroundColor:"#222c49",alignItems:"center",justifyContent:"center"},incomeIcon:{backgroundColor:"#18352f"},expenseIcon:{backgroundColor:"#222c49"},transferIcon:{backgroundColor:"#20293a"},merchantText:{color:"#a6b5ff",fontSize:10,fontWeight:"900"},activityText:{flex:1},activityName:{color:"#eef3ff",fontSize:11,fontWeight:"800"},metaLine:{flexDirection:"row",marginTop:4},activityMeta:{flexShrink:1,color:"#8994aa",fontSize:9},status:{alignSelf:"flex-start",color:"#8994aa",fontSize:8,textTransform:"capitalize",marginTop:3},amount:{color:"#eef3ff",fontSize:10,fontWeight:"900",maxWidth:100,textAlign:"right"},positive:{color:"#9ce8c0"},negative:{color:"#ff8c93"},
  empty:{alignItems:"center",gap:8,paddingVertical:28,paddingHorizontal:16},emptyIcon:{width:38,height:38,borderRadius:13,backgroundColor:"#18352f",alignItems:"center",justifyContent:"center"},emptyTitle:{color:"#eef3ff",fontSize:13,fontWeight:"800"},emptyText:{color:"#8994aa",fontSize:10,lineHeight:16,textAlign:"center"},emptyAction:{marginTop:4,paddingHorizontal:16,paddingVertical:10,borderRadius:11,backgroundColor:"#55c5a1"},emptyActionText:{color:"#09110f",fontSize:10,fontWeight:"900"}
});
