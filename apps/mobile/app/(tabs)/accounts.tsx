import {useCallback,useState} from "react";
import {
  Alert,AppState,PermissionsAndroid,Platform,Pressable,SafeAreaView,ScrollView,
  StyleSheet,Text,TextInput,View
} from "react-native";
import {useFocusEffect} from "expo-router";
import * as SecureStore from "expo-secure-store";
import SmsCapture,{type SmsAccountCandidate}from "@finova/sms-capture";
import {adaptThemeColors,useFinovaStyles}from "../../src/theme";

const API_URL=process.env.EXPO_PUBLIC_API_URL??"https://unified-personal-finance.onrender.com";
type Account={id:string;name:string;account_type:string;institution_name:string|null;masked_account_number:string|null;link_method:"manual"|"sms";currency:string;balanceMinor:number};
const accountTypes=["bank","cash","credit_card","loan","investment"] as const;
const money=(minor:number,currency="INR")=>new Intl.NumberFormat("en-IN",{style:"currency",currency}).format(minor/100);

export default function Accounts(){
  const styles=useFinovaStyles(colors=>adaptThemeColors(baseStyles,colors));
  const [items,setItems]=useState<Account[]>([]);
  const [name,setName]=useState(""),[type,setType]=useState<(typeof accountTypes)[number]>("bank");
  const [institution,setInstitution]=useState(""),[maskedNumber,setMaskedNumber]=useState(""),[opening,setOpening]=useState("");
  const [ownershipConfirmed,setOwnershipConfirmed]=useState(false);
  const [discovered,setDiscovered]=useState<SmsAccountCandidate[]>([]),[confirmedDiscoveries,setConfirmedDiscoveries]=useState<Record<string,boolean>>({});
  const [error,setError]=useState(""),[busy,setBusy]=useState(false);

  const refresh=useCallback(async()=>{
    const token=await SecureStore.getItemAsync("finova_token");if(!token)return;
    const headers={Authorization:`Bearer ${token}`};
    const response=await fetch(`${API_URL}/api/v1/accounts`,{headers});
    if(!response.ok)throw new Error("Could not load accounts.");
    const accountData=(await response.json())as {items:Array<Omit<Account,"balanceMinor">>};
    const withBalances=await Promise.all(accountData.items.map(async account=>{
      const balanceResponse=await fetch(`${API_URL}/api/v1/accounts/${account.id}/balance`,{headers});
      if(!balanceResponse.ok)throw new Error("Could not load account balances.");
      const balance=(await balanceResponse.json())as {balanceMinor:number};
      return {...account,balanceMinor:balance.balanceMinor};
    }));
    setItems(withBalances);setError("");
  },[]);

  useFocusEffect(useCallback(()=>{
    const load=()=>{void refresh().catch(cause=>setError(cause instanceof Error?cause.message:"Could not load accounts."))};
    load();
    const interval=setInterval(()=>{if(AppState.currentState==="active")load()},30_000);
    const subscription=AppState.addEventListener("change",state=>{if(state==="active")load()});
    return()=>{clearInterval(interval);subscription.remove()};
  },[refresh]));

  const scanSms=()=>{
    if(Platform.OS!=="android"||!SmsCapture){
      setError("SMS account discovery requires the installed Android app; it is unavailable in Expo Go and on this device.");
      return;
    }
    Alert.alert(
      "Discover accounts from SMS?",
      "With your permission, Finova will inspect up to 500 recent SMS messages on this device for supported bank/card senders. Parsing stays on-device; message contents are not saved or uploaded. Results are suggestions only. Review each result and confirm you own or are authorized to track it before linking.",
      [
        {text:"Cancel",style:"cancel"},
        {text:"Continue",onPress:()=>{void scanSmsWithConsent()}}
      ]
    );
  };

  const scanSmsWithConsent=async()=>{
    setBusy(true);setError("");
    try{
      const permission=await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.READ_SMS);
      if(permission!==PermissionsAndroid.RESULTS.GRANTED)throw new Error("SMS inbox access was not granted. You can still link an account manually.");
      const results=await SmsCapture!.discoverAccounts(30);
      setDiscovered(results);
      setConfirmedDiscoveries({});
      if(results.length===0)setError("No supported bank or card account hints were found in the recent messages on this device.");
    }catch(cause){
      setError(cause instanceof Error?cause.message:"Could not scan SMS account hints.");
    }finally{
      setBusy(false);
    }
  };

  const createManual=async()=>{
    if(busy)return;
    if(!name.trim()){setError("Enter an account name.");return}
    if(!ownershipConfirmed){setError("Confirm that you own or are authorized to track this account.");return}
    if(maskedNumber&&!/^[xX*•· -]*\d{4}$/.test(maskedNumber)){setError("Enter only a masked account/card number ending in four digits.");return}
    setBusy(true);setError("");
    try{
      const token=await SecureStore.getItemAsync("finova_token");
      if(!token)throw new Error("Sign in again before linking an account.");
      const response=await fetch(`${API_URL}/api/v1/accounts`,{
        method:"POST",
        headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
        body:JSON.stringify({
          name,accountType:type,institutionName:institution||undefined,maskedAccountNumber:maskedNumber||undefined,
          linkMethod:"manual",ownershipConfirmed:true,currency:"INR",
          openingBalanceMinor:Math.round(Number(opening||"0")*100),
          openingDate:new Date().toISOString(),idempotencyKey:crypto.randomUUID()
        })
      });
      const body=await response.json();
      if(!response.ok)throw new Error(body.message??"Could not link account.");
      setName("");setInstitution("");setMaskedNumber("");setOpening("");setOwnershipConfirmed(false);
      await refresh();
    }catch(cause){
      setError(cause instanceof Error?cause.message:"Could not link account.");
    }finally{
      setBusy(false);
    }
  };

  const linkDiscovered=async(candidate:SmsAccountCandidate)=>{
    if(busy)return;
    if(!confirmedDiscoveries[candidate.id]){setError("Confirm account ownership for this discovery before linking.");return}
    setBusy(true);setError("");
    try{
      const token=await SecureStore.getItemAsync("finova_token");
      if(!token)throw new Error("Sign in again before linking an account.");
      const name=`${candidate.institutionName} ${candidate.accountType==="credit_card"?"credit card":"account"}${candidate.maskedAccountNumber?` ${candidate.maskedAccountNumber}`:""}`;
      const response=await fetch(`${API_URL}/api/v1/accounts`,{
        method:"POST",
        headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
        body:JSON.stringify({
          name,accountType:candidate.accountType,institutionName:candidate.institutionName,
          maskedAccountNumber:candidate.maskedAccountNumber??undefined,linkMethod:"sms",
          ownershipConfirmed:true,currency:"INR",openingDate:new Date().toISOString(),
          idempotencyKey:`sms-account:${candidate.id}`
        })
      });
      const body=await response.json();
      if(!response.ok)throw new Error(body.message??"Could not link the discovered account.");
      setDiscovered(current=>current.filter(item=>item.id!==candidate.id));
      setConfirmedDiscoveries(current=>{const next={...current};delete next[candidate.id];return next});
      await refresh();
      if(body.duplicate)setError("This account is already linked to your profile.");
    }catch(cause){
      setError(cause instanceof Error?cause.message:"Could not link the discovered account.");
    }finally{
      setBusy(false);
    }
  };

  const toggleConfirmation=()=>{
    setOwnershipConfirmed(value=>!value);
  };

  return <SafeAreaView style={styles.safe}>
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.title}>Accounts</Text>
      <View style={styles.discoveryCard}>
        <Text style={styles.sectionTitle}>Discover from SMS</Text>
        <Text style={styles.description}>Supported bank and card hints are parsed on this Android device. SMS discovery does not verify ownership or connect to a bank. Each suggestion requires your review and confirmation before linking.</Text>
        <Pressable style={styles.button}onPress={scanSms}disabled={busy}><Text style={styles.buttonText}>{busy?"Working...":"Scan recent SMS for accounts"}</Text></Pressable>
        <Text style={styles.unavailable}>Account Aggregator connections are not configured. No bank credentials or data-sharing consent are requested here.</Text>
      </View>

      {discovered.map(candidate=><View style={styles.candidate}key={candidate.id}>
        <Text style={styles.cardName}>{candidate.institutionName}</Text>
        <Text style={styles.cardType}>{candidate.accountType==="credit_card"?"Credit card":"Bank account"}{candidate.maskedAccountNumber?` · ${candidate.maskedAccountNumber}`:" · number not detected"}</Text>
        <Pressable style={styles.consentRow}onPress={()=>setConfirmedDiscoveries(current=>({...current,[candidate.id]:!current[candidate.id]}))}>
          <View style={[styles.checkbox,confirmedDiscoveries[candidate.id]&&styles.checkboxSelected]}><Text style={styles.checkmark}>{confirmedDiscoveries[candidate.id]?"✓":""}</Text></View>
          <Text style={styles.consentText}>I confirm I own or am authorized to track this account.</Text>
        </Pressable>
        <Pressable style={[styles.secondaryButton,!confirmedDiscoveries[candidate.id]&&styles.disabledButton]}onPress={()=>void linkDiscovered(candidate)}disabled={busy||!confirmedDiscoveries[candidate.id]}>
          <Text style={styles.secondaryButtonText}>Review and link</Text>
        </Pressable>
      </View>)}

      <View style={styles.form}>
        <Text style={styles.sectionTitle}>Link an account manually</Text>
        <Text style={styles.description}>Use this for accounts SMS discovery cannot identify. This creates a private tracking record only; it does not connect to your financial institution.</Text>
        <TextInput placeholder="Account name"placeholderTextColor="#69748a"value={name}onChangeText={setName}style={styles.input}/>
        <View style={styles.types}>{accountTypes.map(item=><Pressable key={item}style={[styles.chip,type===item&&styles.chipActive]}onPress={()=>setType(item)}><Text style={[styles.chipText,type===item&&styles.chipTextActive]}>{item.replace("_"," ")}</Text></Pressable>)}</View>
        <TextInput placeholder="Financial institution (optional)"placeholderTextColor="#69748a"value={institution}onChangeText={setInstitution}style={styles.input}/>
        <TextInput placeholder="Masked number, e.g. ••••1234"placeholderTextColor="#69748a"value={maskedNumber}onChangeText={setMaskedNumber}style={styles.input}/>
        <TextInput placeholder="Opening balance (₹)"placeholderTextColor="#69748a"value={opening}onChangeText={setOpening}keyboardType="decimal-pad"style={styles.input}/>
        <Pressable style={styles.consentRow}onPress={toggleConfirmation}>
          <View style={[styles.checkbox,ownershipConfirmed&&styles.checkboxSelected]}><Text style={styles.checkmark}>{ownershipConfirmed?"✓":""}</Text></View>
          <Text style={styles.consentText}>I confirm I own or am authorized to track this account.</Text>
        </Pressable>
        {error&&<Text style={styles.error}>{error}</Text>}
        <Pressable style={styles.button}onPress={()=>void createManual()}disabled={busy}><Text style={styles.buttonText}>{busy?"Working...":"Add manual tracking account"}</Text></Pressable>
      </View>

      <View style={styles.list}>{items.map(item=><View style={styles.card}key={item.id}>
        <View style={styles.accountIcon}><Text style={styles.accountIconText}>{item.account_type==="credit_card"?"C":item.account_type==="loan"?"L":"A"}</Text></View>
        <View style={styles.cardText}>
          <Text style={styles.cardName}>{item.name}</Text>
          <Text style={styles.cardType}>{item.institution_name??item.account_type.replace("_"," ")}{item.masked_account_number?` · ${item.masked_account_number}`:""} · {item.link_method==="sms"?"SMS suggestion":"manual"}</Text>
        </View>
        <Text style={styles.cardAmount}>{money(item.balanceMinor,item.currency)}</Text>
      </View>)}</View>
    </ScrollView>
  </SafeAreaView>;
}

const baseStyles=StyleSheet.create({
  safe:{flex:1,backgroundColor:"#090c14"},
  content:{padding:18,paddingBottom:36,gap:12},
  title:{color:"#eef3ff",fontSize:30,fontWeight:"900"},
  sectionTitle:{color:"#eef3ff",fontSize:17,fontWeight:"900"},
  description:{color:"#aab4c7",fontSize:12,lineHeight:18},
  discoveryCard:{backgroundColor:"#111827",borderWidth:1,borderColor:"#1d2638",borderRadius:18,padding:14,gap:10},
  unavailable:{color:"#d5b978",fontSize:11,lineHeight:16},
  form:{backgroundColor:"#111827",borderWidth:1,borderColor:"#1d2638",borderRadius:18,padding:14,gap:10},
  input:{borderWidth:1,borderColor:"#263247",borderRadius:10,padding:12,backgroundColor:"#0d1421",color:"#eef3ff"},
  types:{flexDirection:"row",flexWrap:"wrap",gap:6},
  chip:{paddingVertical:8,paddingHorizontal:10,borderRadius:18,backgroundColor:"#20293a"},
  chipActive:{backgroundColor:"#55c5a1"},
  chipText:{color:"#8994aa",fontSize:11,textTransform:"capitalize"},
  chipTextActive:{color:"#09110f",fontWeight:"800"},
  consentRow:{flexDirection:"row",alignItems:"center",gap:9},
  checkbox:{width:20,height:20,borderRadius:5,borderWidth:1,borderColor:"#69748a",alignItems:"center",justifyContent:"center"},
  checkboxSelected:{backgroundColor:"#55c5a1",borderColor:"#55c5a1"},
  checkmark:{color:"#09110f",fontSize:14,fontWeight:"900"},
  consentText:{flex:1,color:"#aab4c7",fontSize:11,lineHeight:16},
  button:{backgroundColor:"#55c5a1",borderRadius:10,padding:12,alignItems:"center"},
  buttonText:{color:"#09110f",fontWeight:"900"},
  secondaryButton:{backgroundColor:"#20293a",borderRadius:10,padding:10,alignItems:"center"},
  secondaryButtonText:{color:"#eef3ff",fontWeight:"800"},
  disabledButton:{opacity:0.45},
  error:{color:"#ff8c93"},
  candidate:{backgroundColor:"#111827",borderWidth:1,borderColor:"#1d2638",borderRadius:16,padding:14,gap:9},
  list:{gap:10},
  card:{backgroundColor:"#111827",borderWidth:1,borderColor:"#1d2638",borderRadius:16,padding:14,flexDirection:"row",alignItems:"center"},
  accountIcon:{width:38,height:38,borderRadius:12,backgroundColor:"#20293a",alignItems:"center",justifyContent:"center",marginRight:10},
  accountIconText:{color:"#55c5a1",fontWeight:"900"},
  cardText:{flex:1},
  cardName:{color:"#eef3ff",fontSize:14,fontWeight:"800"},
  cardType:{color:"#8994aa",fontSize:10,textTransform:"capitalize",marginTop:3},
  cardAmount:{color:"#eef3ff",fontWeight:"900"}
});
