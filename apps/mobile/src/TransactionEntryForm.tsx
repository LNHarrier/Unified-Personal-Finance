import {useCallback,useState} from "react";
import {ActivityIndicator,KeyboardAvoidingView,Platform,Pressable,ScrollView,StyleSheet,Text,TextInput,View} from "react-native";
import {useFocusEffect,router} from "expo-router";
import * as SecureStore from "expo-secure-store";
import {useFinovaStyles,useFinovaTheme}from "./theme";

const API_URL=process.env.EXPO_PUBLIC_API_URL??"https://unified-personal-finance.onrender.com";
type Account={id:string;name:string;currency:string};

export function TransactionEntryForm({onSaved}:{onSaved?:()=>void}){
  const {colors}=useFinovaTheme();
  const styles=useFinovaStyles(theme=>StyleSheet.create({
    content:{gap:14,paddingBottom:28},
    intro:{gap:4},eyebrow:{color:theme.muted,fontSize:9,fontWeight:"900",letterSpacing:1.4},
    title:{color:theme.text,fontSize:20,fontWeight:"800",letterSpacing:-.4},
    description:{color:theme.muted,fontSize:11,lineHeight:17},
    form:{gap:14,padding:16,borderWidth:1,borderColor:theme.border,borderRadius:20,backgroundColor:theme.surface},
    types:{flexDirection:"row",padding:4,borderRadius:13,backgroundColor:theme.surfaceSoft},
    typeButton:{flex:1,minHeight:42,alignItems:"center",justifyContent:"center",borderRadius:10},
    typeButtonActive:{backgroundColor:theme.surface,shadowColor:"#000",shadowOpacity:.08,shadowRadius:5,elevation:1},
    typeText:{color:theme.muted,fontSize:12,fontWeight:"700"},typeTextActive:{color:theme.text},
    label:{color:theme.textSecondary,fontSize:10,fontWeight:"800",marginBottom:6},
    accounts:{gap:8,paddingRight:16},accountChip:{minHeight:42,justifyContent:"center",paddingHorizontal:13,borderWidth:1,borderColor:theme.border,borderRadius:12,backgroundColor:theme.surface},
    accountChipActive:{borderColor:theme.accent,backgroundColor:theme.accentSoft},accountText:{color:theme.textSecondary,fontSize:11,fontWeight:"700"},accountTextActive:{color:theme.accentText},
    input:{minHeight:48,borderWidth:1,borderColor:theme.borderStrong,borderRadius:12,backgroundColor:theme.input,color:theme.text,paddingHorizontal:13,fontSize:14},
    amountInput:{minHeight:62,fontSize:25,fontWeight:"800",letterSpacing:-.5},
    button:{minHeight:48,alignItems:"center",justifyContent:"center",borderRadius:13,backgroundColor:theme.accent},
    buttonText:{color:theme.accentText,fontSize:13,fontWeight:"900"},
    error:{color:theme.negative,backgroundColor:theme.negativeSoft,padding:10,borderRadius:10,fontSize:11},
    empty:{alignItems:"center",gap:9,padding:20,borderWidth:1,borderColor:theme.border,borderRadius:18,backgroundColor:theme.surface},
    emptyText:{color:theme.muted,fontSize:12,textAlign:"center"}
  }));
  const [accounts,setAccounts]=useState<Account[]>([]);
  const [accountId,setAccountId]=useState("");
  const [kind,setKind]=useState<"expense"|"income">("expense");
  const [amount,setAmount]=useState("");
  const [description,setDescription]=useState("");
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const refresh=useCallback(async()=>{
    const token=await SecureStore.getItemAsync("finova_token");
    if(!token)throw new Error("Sign in again before adding a transaction.");
    const response=await fetch(`${API_URL}/api/v1/accounts`,{headers:{Authorization:`Bearer ${token}`}});
    const body=await response.json();
    if(!response.ok)throw new Error(body.message??"Could not load accounts.");
    const items=(body as {items:Account[]}).items;
    setAccounts(items);
    setAccountId(current=>items.some(account=>account.id===current)?current:items[0]?.id??"");
    setError("");
  },[]);
  useFocusEffect(useCallback(()=>{
    let active=true;
    void refresh().catch(cause=>{if(active)setError(cause instanceof Error?cause.message:"Could not load accounts.")}).finally(()=>{if(active)setLoading(false)});
    return()=>{active=false};
  },[refresh]));
  const save=async()=>{
    if(saving)return;
    const amountMinor=Math.round(Number(amount)*100);
    if(!Number.isSafeInteger(amountMinor)||amountMinor<=0){setError("Enter an amount greater than zero.");return}
    const account=accounts.find(item=>item.id===accountId);
    if(!account){setError("Choose an account before saving.");return}
    setSaving(true);setError("");
    try{
      const token=await SecureStore.getItemAsync("finova_token");
      if(!token)throw new Error("Sign in again before adding a transaction.");
      const response=await fetch(`${API_URL}/api/v1/transactions`,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({transactionType:kind,amountMinor,currency:account.currency,accountId,description:description.trim(),transactionAt:new Date().toISOString(),idempotencyKey:crypto.randomUUID()})});
      const body=await response.json();
      if(!response.ok)throw new Error(body.message??"Could not save transaction.");
      setAmount("");setDescription("");onSaved?.();
    }catch(cause){setError(cause instanceof Error?cause.message:"Could not save transaction.")}
    finally{setSaving(false)}
  };
  return <KeyboardAvoidingView behavior={Platform.OS==="ios"?"padding":undefined}style={{flex:1}}><ScrollView keyboardShouldPersistTaps="handled"contentContainerStyle={styles.content}>
    <View style={styles.intro}><Text style={styles.eyebrow}>NEW ENTRY</Text><Text style={styles.title}>Capture a transaction</Text><Text style={styles.description}>Add income or spending to your account activity.</Text></View>
    {loading?<View style={styles.empty}><ActivityIndicator color={colors.accent}/></View>:accounts.length===0?<View style={styles.empty}><Text style={styles.title}>Link an account first</Text><Text style={styles.emptyText}>Transactions need an account to keep your balances accurate.</Text><Pressable style={styles.button}onPress={()=>router.push("/(tabs)/accounts")}><Text style={styles.buttonText}>Go to accounts</Text></Pressable></View>:<View style={styles.form}>
      <View style={styles.types}>{(["expense","income"]as const).map(item=><Pressable key={item}style={[styles.typeButton,kind===item&&styles.typeButtonActive]}onPress={()=>setKind(item)}accessibilityRole="radio"accessibilityState={{checked:kind===item}}><Text style={[styles.typeText,kind===item&&styles.typeTextActive]}>{item==="expense"?"Expense":"Income"}</Text></Pressable>)}</View>
      <View><Text style={styles.label}>Account</Text><ScrollView horizontal showsHorizontalScrollIndicator={false}contentContainerStyle={styles.accounts}>{accounts.map(account=><Pressable key={account.id}style={[styles.accountChip,accountId===account.id&&styles.accountChipActive]}onPress={()=>setAccountId(account.id)}accessibilityRole="radio"accessibilityState={{checked:accountId===account.id}}><Text style={[styles.accountText,accountId===account.id&&styles.accountTextActive]}>{account.name}</Text></Pressable>)}</ScrollView></View>
      <View><Text style={styles.label}>Amount</Text><TextInput accessibilityLabel="Transaction amount"placeholder="0.00"placeholderTextColor={colors.subtle}value={amount}onChangeText={setAmount}keyboardType="decimal-pad"style={[styles.input,styles.amountInput]}/></View>
      <View><Text style={styles.label}>Description or merchant</Text><TextInput accessibilityLabel="Description or merchant"placeholder="What was this for?"placeholderTextColor={colors.subtle}value={description}onChangeText={setDescription}maxLength={160}style={styles.input}/></View>
      {error&&<Text style={styles.error}accessibilityRole="alert">{error}</Text>}
      <Pressable style={styles.button}onPress={()=>void save()}disabled={saving}accessibilityRole="button"><Text style={styles.buttonText}>{saving?"Saving transaction...":"Save transaction"}</Text></Pressable>
    </View>}
  </ScrollView></KeyboardAvoidingView>;
}
