import {useCallback,useState} from "react";
import {Alert,Linking,PermissionsAndroid,Platform,Pressable,SafeAreaView,ScrollView,StyleSheet,Text,TextInput,View}from "react-native";
import {Ionicons}from "@expo/vector-icons";
import {router,useFocusEffect} from "expo-router";
import * as SecureStore from "expo-secure-store";
import SmsCapture,{type SmsCandidate}from "@finova/sms-capture";
import {adaptThemeColors,useFinovaStyles,useFinovaTheme}from "../../src/theme";

const API_URL=process.env.EXPO_PUBLIC_API_URL??"https://unified-personal-finance.onrender.com";
type Account={id:string;name:string;currency:string};
type Category={id:string;name:string;category_type:"expense"|"income"};
type CandidateEdit={amount:string;merchant:string;transactionType:"expense"|"income";transactionDate:string;categoryId:string};
const money=(minor:number,currency:string)=>new Intl.NumberFormat("en-IN",{style:"currency",currency}).format(minor/100);

export default function More(){
 const {colors,mode,toggleTheme,preferenceError}=useFinovaTheme();
 const styles=useFinovaStyles(theme=>({...adaptThemeColors(baseStyles,theme),...StyleSheet.create({
  pageHeader:{flexDirection:"row" as const,justifyContent:"space-between" as const,alignItems:"center" as const,marginBottom:16},
  eyebrow:{color:theme.muted,fontSize:9,fontWeight:"900" as const,letterSpacing:1.2},
  themeButton:{width:42,height:42,borderRadius:14,borderWidth:1,borderColor:theme.border,backgroundColor:theme.surface,alignItems:"center" as const,justifyContent:"center" as const},
  moduleGrid:{flexDirection:"row" as const,flexWrap:"wrap" as const,gap:10,marginBottom:16},
  moduleCard:{flexGrow:1 as const,flexBasis:140 as const,minHeight:132,padding:13,borderRadius:17,borderWidth:1,borderColor:theme.border,backgroundColor:theme.surface,justifyContent:"space-between" as const},
  moduleIcon:{width:34,height:34,borderRadius:11,backgroundColor:theme.accentSoft,alignItems:"center" as const,justifyContent:"center" as const},
  moduleName:{color:theme.text,fontSize:13,fontWeight:"800" as const,marginTop:8},
  moduleDetail:{color:theme.muted,fontSize:9,lineHeight:14}
 })}));
 const [enabled,setEnabled]=useState(false),[autoSync,setAutoSync]=useState(false),[permissionGranted,setPermissionGranted]=useState(false),[permissionBlocked,setPermissionBlocked]=useState(false);
 const [candidates,setCandidates]=useState<SmsCandidate[]>([]),[accounts,setAccounts]=useState<Account[]>([]),[categories,setCategories]=useState<Category[]>([]);
 const [defaultAccountId,setDefaultAccountId]=useState(""),[accountByCandidate,setAccountByCandidate]=useState<Record<string,string>>({}),[edits,setEdits]=useState<Record<string,CandidateEdit>>({});
 const [phoneNumber,setPhoneNumber]=useState(""),[phonePassword,setPhonePassword]=useState(""),[linkedPhoneNumber,setLinkedPhoneNumber]=useState<string|null>(null),[phoneVerified,setPhoneVerified]=useState(false),[phoneError,setPhoneError]=useState("");
 const [passwordCurrent,setPasswordCurrent]=useState(""),[passwordNext,setPasswordNext]=useState(""),[passwordConfirm,setPasswordConfirm]=useState(""),[passwordError,setPasswordError]=useState(""),[passwordNotice,setPasswordNotice]=useState("");
 const [error,setError]=useState(""),[busy,setBusy]=useState(false);
 const refresh=useCallback(async()=>{
  if(Platform.OS!=="android"||!SmsCapture)return;
  try{
   const state=await SmsCapture.getCaptureState();
   if(state.enabled&&!state.permissionGranted)SmsCapture.setEnabled(false);
   setEnabled(state.enabled&&state.permissionGranted);setPermissionGranted(state.permissionGranted);setCandidates(await SmsCapture.getCandidates());
   const token=await SecureStore.getItemAsync("finova_token");
   if(!token){
    if(state.syncEnabled)await SmsCapture.disableSync();
    setAutoSync(false);
    return;
   }
   const headers={Authorization:`Bearer ${token}`};
   const [userResponse,accountResponse,categoryResponse]=await Promise.all([
    fetch(`${API_URL}/api/v1/users/me`,{headers}),
    fetch(`${API_URL}/api/v1/accounts`,{headers}),
    fetch(`${API_URL}/api/v1/categories`,{headers})
   ]);
   if(!userResponse.ok||!accountResponse.ok||!categoryResponse.ok)throw new Error("Could not load accounts and categories for SMS review.");
   const userData=(await userResponse.json())as {user:{id:string;phoneNumber:string|null;phoneVerified:boolean}};
   const accountData=(await accountResponse.json())as {items:Account[]};
   const categoryData=(await categoryResponse.json())as {items:Category[]};
   setAccounts(accountData.items);setCategories(categoryData.items);
   setLinkedPhoneNumber(userData.user.phoneNumber);
   setPhoneVerified(userData.user.phoneVerified);
   const storedDefault=await SecureStore.getItemAsync(`finova_sms_default_account_${userData.user.id}`);
   const configuredForUser=state.syncEnabled&&state.syncOwnerId===userData.user.id;
   const nextDefault=configuredForUser?state.syncAccountId??"":storedDefault??"";
   const validDefault=accountData.items.some(account=>account.id===nextDefault);
   setDefaultAccountId(validDefault?nextDefault:"");
   setAutoSync(configuredForUser&&validDefault);
   if(state.syncEnabled&&(!configuredForUser||!validDefault))await SmsCapture.disableSync();
   else if(configuredForUser&&validDefault){
    const categoryIds=Object.fromEntries(categoryData.items.map(category=>[category.name.toLowerCase(),category.id]));
    await SmsCapture.configureSync(API_URL,token,userData.user.id,nextDefault,categoryIds);
   }
  }catch(cause){setError(cause instanceof Error?cause.message:"Could not load SMS capture status")}
 },[]);
 useFocusEffect(useCallback(()=>{void refresh()},[refresh]));

 const savePhoneLink=async()=>{
  setPhoneError("");
  try{
   const token=await SecureStore.getItemAsync("finova_token");
   if(!token)throw new Error("Sign in again before linking a phone number.");
   const response=await fetch(`${API_URL}/api/v1/users/me/phone/link`,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({phoneNumber,password:phonePassword})});
   const body=await response.json();
   if(!response.ok)throw new Error(body.message??"Could not save mobile number.");
   setLinkedPhoneNumber(body.user.phoneNumber);setPhoneVerified(false);setPhoneNumber("");setPhonePassword("");
  }catch(cause){setPhoneError(cause instanceof Error?cause.message:"Could not save mobile number")}
 };

 const changePassword=async()=>{
  if(busy)return;
  setPasswordError("");setPasswordNotice("");
  if(passwordNext!==passwordConfirm){setPasswordError("The new passwords do not match.");return}
  setBusy(true);
  try{
   const token=await SecureStore.getItemAsync("finova_token");
   if(!token)throw new Error("Sign in again before changing your password.");
   const response=await fetch(`${API_URL}/api/v1/users/me/password/change`,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({currentPassword:passwordCurrent,newPassword:passwordNext})});
   const body=await response.json();
   if(!response.ok)throw new Error(body.message??"Could not change password.");
   await SecureStore.setItemAsync("finova_token",body.token);
   setPasswordCurrent("");setPasswordNext("");setPasswordConfirm("");
   await refresh();
   setPasswordNotice("Password updated. Other signed-in sessions have been revoked.");
  }catch(cause){setPasswordError(cause instanceof Error?cause.message:"Could not change password")}
  finally{setBusy(false)}
 };

 const signOut=async()=>{
  if(busy)return;
  setBusy(true);
  try{
   const token=await SecureStore.getItemAsync("finova_token");
   await SmsCapture?.disableSync();
   setAutoSync(false);
   let revocationFailed=false;
   if(token){
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),5000);
    try{
     const response=await fetch(`${API_URL}/api/v1/auth/logout`,{method:"POST",headers:{Authorization:`Bearer ${token}`},signal:controller.signal});
     revocationFailed=!response.ok&&response.status!==401;
    }catch{
     revocationFailed=true;
    }finally{
     clearTimeout(timeout);
    }
   }
   await SecureStore.deleteItemAsync("finova_token");
   router.replace("/");
   if(revocationFailed)Alert.alert("Signed out on this device","The server session could not be revoked and will expire after inactivity.");
  }catch{
   Alert.alert("Sign-out failed","Finova could not safely clear this device's session. Please try again.");
  }finally{
   setBusy(false);
  }
 };

 const enableCapture=async()=>{
  if(!SmsCapture){setError("SMS capture requires the installed Android app build; it is unavailable in Expo Go.");return}
  setError("");setBusy(true);
  try{
   const permissions=await PermissionsAndroid.requestMultiple([
    PermissionsAndroid.PERMISSIONS.READ_SMS,
    PermissionsAndroid.PERMISSIONS.RECEIVE_SMS
   ]);
   const outcomes=Object.values(permissions);
   const granted=outcomes.every(value=>value===PermissionsAndroid.RESULTS.GRANTED);
   if(!granted){
    setPermissionBlocked(outcomes.includes(PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN));
    throw new Error("SMS access was not granted. You can still add transactions manually; capture remains off.");
   }
   setPermissionBlocked(false);SmsCapture.setEnabled(true);setEnabled(true);setPermissionGranted(true);
   setCandidates(await SmsCapture.scanRecent(30));
  }catch(cause){setError(cause instanceof Error?cause.message:"Could not enable SMS capture")}
  finally{setBusy(false)}
 };

 const disableCapture=()=>{
  SmsCapture?.setEnabled(false);setEnabled(false);setError("");
 };
 const selectDefaultAccount=async(accountId:string)=>{
  setError("");
  try{
   const token=await SecureStore.getItemAsync("finova_token");
   if(!token)throw new Error("Sign in again before selecting a default account.");
   const response=await fetch(`${API_URL}/api/v1/users/me`,{headers:{Authorization:`Bearer ${token}`}});
   if(!response.ok)throw new Error("Could not verify the signed-in account.");
   const data=(await response.json())as {user:{id:string}};
   await SecureStore.setItemAsync(`finova_sms_default_account_${data.user.id}`,accountId);
   if(autoSync){
    const categoryIds=Object.fromEntries(categories.map(category=>[category.name.toLowerCase(),category.id]));
    await SmsCapture?.configureSync(API_URL,token,data.user.id,accountId,categoryIds);
   }
   setDefaultAccountId(accountId);
  }catch(cause){setError(cause instanceof Error?cause.message:"Could not set the default account")}
 };
 const toggleAutoSync=async()=>{
  if(!SmsCapture)return;
  if(autoSync){
   setBusy(true);setError("");
   try{await SmsCapture.disableSync();setAutoSync(false)}
   catch(cause){setError(cause instanceof Error?cause.message:"Could not disable synchronization")}
   finally{setBusy(false)}
   return;
  }
  if(!defaultAccountId){setError("Choose a default account before enabling automatic synchronization.");return}
  setBusy(true);setError("");
  try{
   const token=await SecureStore.getItemAsync("finova_token");
   if(!token)throw new Error("Sign in again before enabling synchronization.");
   const response=await fetch(`${API_URL}/api/v1/users/me`,{headers:{Authorization:`Bearer ${token}`}});
   if(!response.ok)throw new Error("Could not verify the signed-in account.");
   const data=(await response.json())as {user:{id:string}};
   const categoryIds=Object.fromEntries(categories.map(category=>[category.name.toLowerCase(),category.id]));
   await SecureStore.setItemAsync(`finova_sms_default_account_${data.user.id}`,defaultAccountId);
   await SmsCapture.configureSync(API_URL,token,data.user.id,defaultAccountId,categoryIds);
   setAutoSync(true);
  }catch(cause){setError(cause instanceof Error?cause.message:"Could not enable synchronization")}
  finally{setBusy(false)}
 };
 const retrySync=async()=>{
  if(!SmsCapture)return;
  setBusy(true);setError("");
  try{await SmsCapture.syncPending()}catch(cause){setError(cause instanceof Error?cause.message:"Could not retry synchronization")}
  finally{setBusy(false)}
 };

 const defaultEdit=(candidate:SmsCandidate):CandidateEdit=>({
  amount:(candidate.amountMinor/100).toFixed(2),
  merchant:candidate.merchant,
  transactionType:candidate.transactionType,
  transactionDate:candidate.transactionAt.slice(0,10),
  categoryId:categories.find(item=>item.name.toLowerCase()===candidate.suggestedCategory.toLowerCase()&&item.category_type===candidate.transactionType)?.id??""
 });
 const updateEdit=(candidate:SmsCandidate,patch:Partial<CandidateEdit>)=>{
  setEdits(current=>({...current,[candidate.id]:{...current[candidate.id]??defaultEdit(candidate),...patch}}));
 };
 const confirmCandidate=async(candidate:SmsCandidate)=>{
  const edit=edits[candidate.id]??defaultEdit(candidate);
  const accountId=accountByCandidate[candidate.id]??accounts[0]?.id;
  const amountMinor=Math.round(Number(edit.amount)*100);
  if(!accountId){setError("Create an account before confirming a detected transaction.");return}
  if(!Number.isSafeInteger(amountMinor)||amountMinor<=0){setError("Enter a valid amount greater than zero.");return}
  if(!edit.merchant.trim()){setError("Enter the merchant or sender name.");return}
  if(!edit.categoryId){setError("Choose a category before confirming this transaction.");return}
  if(!/^\d{4}-\d{2}-\d{2}$/.test(edit.transactionDate)||Number.isNaN(Date.parse(`${edit.transactionDate}T00:00:00Z`))){setError("Enter the transaction date as YYYY-MM-DD.");return}
  if(busy)return;
  setBusy(true);setError("");
  try{
   const token=await SecureStore.getItemAsync("finova_token");
   if(!token)throw new Error("Sign in again before confirming this transaction.");
   const transactionAt=new Date(`${edit.transactionDate}T12:00:00.000Z`).toISOString();
   const response=await fetch(`${API_URL}/api/v1/transactions`,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({transactionType:edit.transactionType,amountMinor,currency:candidate.currency,accountId,categoryId:edit.categoryId,description:edit.merchant.trim(),transactionAt,idempotencyKey:`sms:${candidate.id}`,sourceType:"sms",sourceReference:candidate.id})});
   const result=await response.json();
   if(!response.ok)throw new Error(result.message??"Could not save transaction");
   SmsCapture?.removeCandidate(candidate.id);
   setCandidates(current=>current.filter(item=>item.id!==candidate.id));
   setEdits(current=>{const next={...current};delete next[candidate.id];return next});
  }catch(cause){setError(cause instanceof Error?cause.message:"Could not save transaction")}
  finally{setBusy(false)}
 };

 const clearCandidates=()=>Alert.alert("Delete detected candidates?","This clears only locally stored SMS-derived candidates. It does not delete SMS messages or financial transactions.",[{text:"Cancel",style:"cancel"},{text:"Delete",style:"destructive",onPress:()=>{SmsCapture?.clearCandidates();setCandidates([]);setEdits({})}}]);
 const items=[
  {title:"Accounts",detail:"Linked balances",route:"/(tabs)/accounts",icon:"wallet-outline" as const},
  {title:"Reports",detail:"Cash flow and spending",route:"/(tabs)/reports",icon:"stats-chart-outline" as const},
  {title:"Activity",detail:"Transaction history",route:"/(tabs)/transactions",icon:"swap-horizontal-outline" as const},
  {title:"Add entry",detail:"Record income or expense",route:"/(tabs)/add",icon:"add-circle-outline" as const},
  {title:"Cards",detail:"Limits and ledger balances",route:"/(tabs)/finance-tools?section=cards",icon:"card-outline" as const},
  {title:"Loans",detail:"Balances and installments",route:"/(tabs)/finance-tools?section=loans",icon:"trending-down-outline" as const},
  {title:"Bills",detail:"Scheduled payments",route:"/(tabs)/finance-tools?section=bills",icon:"calendar-outline" as const},
  {title:"Insights",detail:"Signals from posted activity",route:"/(tabs)/finance-tools?section=insights",icon:"sparkles-outline" as const}
 ];
 return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.content}>
  <View style={styles.pageHeader}><View><Text style={styles.eyebrow}>PREFERENCES &amp; TOOLS</Text><Text style={styles.title}>More</Text></View><Pressable style={styles.themeButton}onPress={()=>void toggleTheme()}accessibilityRole="button"accessibilityLabel={`Switch to ${mode==="light"?"dark":"light"} theme`}><Ionicons name={mode==="light"?"moon-outline":"sunny-outline"}size={18}color={colors.accent}/></Pressable></View>
  {preferenceError&&<Text style={styles.error}>{preferenceError}</Text>}
  <View style={styles.moduleGrid}>{items.map(item=><Pressable style={styles.moduleCard}key={item.title}onPress={()=>router.push(item.route)}accessibilityRole="button"><View style={styles.moduleIcon}><Ionicons name={item.icon}size={19}color={colors.accent}/></View><Text style={styles.moduleName}>{item.title}</Text><Text style={styles.moduleDetail}>{item.detail}</Text></Pressable>)}</View>
  <View style={styles.smsCard}>
   <Text style={styles.smsTitle}>Account security</Text>
   <Text style={styles.description}>{linkedPhoneNumber?`${phoneVerified?"Verified":"Unverified"} mobile number: ${linkedPhoneNumber}`:"Add a mobile number to this existing profile. Confirm your current password; this does not verify phone ownership or change your existing financial data."}</Text>
   {!linkedPhoneNumber&&<><TextInput placeholder="Mobile number (+919876543210)"placeholderTextColor="#69748a"value={phoneNumber}onChangeText={setPhoneNumber}keyboardType="phone-pad"style={styles.input}/><TextInput placeholder="Current password"placeholderTextColor="#69748a"value={phonePassword}onChangeText={setPhonePassword}secureTextEntry autoComplete="current-password"style={styles.input}/><Pressable style={styles.button}onPress={()=>void savePhoneLink()}><Text style={styles.buttonText}>Save mobile number</Text></Pressable>{!!phoneError&&<Text style={styles.error}>{phoneError}</Text>}</>}
   <Text style={styles.smsTitle}>Change password</Text>
   <Text style={styles.description}>Confirm your current password. Changing it signs out your other devices. Use at least 12 characters and no more than 72 UTF-8 bytes.</Text>
   <TextInput placeholder="Current password"placeholderTextColor="#69748a"value={passwordCurrent}onChangeText={setPasswordCurrent}secureTextEntry autoComplete="current-password"style={styles.input}/>
   <TextInput placeholder="New password (12+ characters)"placeholderTextColor="#69748a"value={passwordNext}onChangeText={setPasswordNext}secureTextEntry autoComplete="new-password"style={styles.input}/>
   <TextInput placeholder="Confirm new password"placeholderTextColor="#69748a"value={passwordConfirm}onChangeText={setPasswordConfirm}secureTextEntry autoComplete="new-password"style={styles.input}/>
   <Pressable style={styles.button}onPress={()=>void changePassword()}disabled={busy}><Text style={styles.buttonText}>{busy?"Updating...":"Change password"}</Text></Pressable>
   {!!passwordError&&<Text style={styles.error}>{passwordError}</Text>}{!!passwordNotice&&<Text style={styles.status}>{passwordNotice}</Text>}
  </View>
  <View style={styles.smsCard}>
   <Text style={styles.smsTitle}>SMS transaction detection</Text>
   <Text style={styles.description}>With your permission, Finova scans up to 30 days of recent inbox messages once, then checks new incoming messages while enabled. Parsing stays on-device; message text is never saved or uploaded. Detected details are encrypted locally and expire after 30 days. Without automatic sync, you review and can edit every candidate before posting.</Text>
   <Text style={styles.disclosure}>This uses Android SMS permissions, which Google Play restricts. Enabling it is optional; the rest of the app remains available without access. Play distribution requires an approved SMS-based money-management declaration.</Text>
   <Text style={styles.candidateDetail}>Default account for automatic synchronization</Text>
   <View style={styles.accountChoices}>{accounts.map(account=><Pressable key={account.id}style={[styles.accountChip,defaultAccountId===account.id&&styles.accountChipSelected]}onPress={()=>void selectDefaultAccount(account.id)}><Text style={styles.accountText}>{account.name}</Text></Pressable>)}</View>
   <Pressable style={[styles.button,autoSync&&styles.buttonOff]}onPress={()=>void toggleAutoSync()}disabled={busy||(!autoSync&&accounts.length===0)}>
    <Text style={styles.buttonText}>{autoSync?"Turn off automatic synchronization":"Enable automatic synchronization"}</Text>
   </Pressable>
   <Text style={styles.description}>{autoSync?"New matches and the one-time recent inbox scan are sent to your selected account automatically. Offline items retry when connectivity returns; account and category IDs are encrypted on-device.":"Automatic posting is off. Detected messages stay encrypted on this device until you review and confirm them."}</Text>
   {accounts.length===0&&<Text style={styles.error}>Link a manual or SMS-discovered account before enabling automatic synchronization.</Text>}
   <Pressable style={[styles.button,enabled&&styles.buttonOff]}onPress={enabled?disableCapture:enableCapture}disabled={busy}>
    <Text style={styles.buttonText}>{busy?"Working...":enabled?"Turn off SMS detection":"I understand — enable detection"}</Text>
   </Pressable>
   {permissionBlocked&&<Pressable onPress={()=>void Linking.openSettings()}><Text style={styles.clear}>Open Android app permissions</Text></Pressable>}
   {enabled&&<Text style={styles.status}>{permissionGranted?"On: new incoming financial alerts are checked on-device.":"Permission unavailable; detection is paused. Turn it off and re-enable after restoring permission in Android settings."}</Text>}
   {!!error&&<Text style={styles.error}>{error}</Text>}
   {candidates.map(candidate=>{
    const edit=edits[candidate.id]??defaultEdit(candidate);
    const availableCategories=categories.filter(item=>item.category_type===edit.transactionType);
    return <View style={styles.candidate}key={candidate.id}>
     <Text style={styles.candidateName}>Review detected transaction</Text>
     <Text style={styles.candidateDetail}>Suggested: {candidate.merchant} · {candidate.transactionType} · {candidate.suggestedCategory}</Text>
     {!!candidate.syncError&&<Text style={styles.error}>{candidate.syncError}</Text>}
     <TextInput accessibilityLabel="Corrected merchant"placeholder="Merchant or sender"placeholderTextColor="#69748a"value={edit.merchant}onChangeText={value=>updateEdit(candidate,{merchant:value})}style={styles.input}/>
     <TextInput accessibilityLabel="Corrected amount"placeholder="Amount"placeholderTextColor="#69748a"value={edit.amount}onChangeText={value=>updateEdit(candidate,{amount:value})}keyboardType="decimal-pad"style={styles.input}/>
     <TextInput accessibilityLabel="Corrected date"placeholder="Date (YYYY-MM-DD)"placeholderTextColor="#69748a"value={edit.transactionDate}onChangeText={value=>updateEdit(candidate,{transactionDate:value})}style={styles.input}/>
     <View style={styles.accountChoices}>{(["expense","income"]as const).map(type=><Pressable key={type}style={[styles.accountChip,edit.transactionType===type&&styles.accountChipSelected]}onPress={()=>updateEdit(candidate,{transactionType:type,categoryId:categories.find(item=>item.category_type===type)?.id??""})}><Text style={styles.accountText}>{type==="expense"?"Debit":"Credit"}</Text></Pressable>)}</View>
     <Text style={styles.candidateDetail}>Category</Text>
     <View style={styles.accountChoices}>{availableCategories.map(category=><Pressable key={category.id}style={[styles.accountChip,edit.categoryId===category.id&&styles.accountChipSelected]}onPress={()=>updateEdit(candidate,{categoryId:category.id})}><Text style={styles.accountText}>{category.name}</Text></Pressable>)}</View>
     <Text style={styles.candidateDetail}>Account · {candidate.sender}{candidate.accountHint?` · ${candidate.accountHint}`:""}</Text>
     <View style={styles.accountChoices}>{accounts.map(account=><Pressable key={account.id}style={[styles.accountChip,(accountByCandidate[candidate.id]??accounts[0]?.id)===account.id&&styles.accountChipSelected]}onPress={()=>setAccountByCandidate(current=>({...current,[candidate.id]:account.id}))}><Text style={styles.accountText}>{account.name}</Text></Pressable>)}</View>
     <Text style={styles.amount}>{edit.transactionType==="expense"?"−":"+"}{money(Number(edit.amount)*100||0,candidate.currency)}</Text>
     <Pressable style={styles.confirmButton}onPress={()=>void confirmCandidate(candidate)}disabled={busy}><Text style={styles.confirmText}>Confirm and add transaction</Text></Pressable>
    </View>
   })}
   {autoSync&&candidates.length>0&&<Pressable style={styles.confirmButton}onPress={()=>void retrySync()}disabled={busy}><Text style={styles.confirmText}>Retry pending synchronization</Text></Pressable>}
   {candidates.length>0&&<Pressable onPress={clearCandidates}><Text style={styles.clear}>Clear locally stored candidates</Text></Pressable>}
  </View>
  <Pressable style={styles.signOutButton}onPress={()=>void signOut()}disabled={busy}><Text style={styles.signOutText}>{busy?"Signing out...":"Sign out"}</Text></Pressable>
 </ScrollView></SafeAreaView>
}
const baseStyles=StyleSheet.create({safe:{flex:1,backgroundColor:"#090c14"},content:{padding:18,paddingBottom:36},title:{color:"#eef3ff",fontSize:30,fontWeight:"900",marginBottom:18},grid:{gap:12,marginBottom:16},card:{backgroundColor:"#111827",borderWidth:1,borderColor:"#1d2638",borderRadius:18,padding:18,minHeight:92,justifyContent:"flex-end"},label:{color:"#55c5a1",fontSize:10,fontWeight:"900",letterSpacing:1},name:{color:"#eef3ff",fontSize:18,fontWeight:"900",marginTop:6},smsCard:{backgroundColor:"#111827",borderWidth:1,borderColor:"#1d2638",borderRadius:18,padding:16,gap:10},smsTitle:{color:"#eef3ff",fontSize:18,fontWeight:"900"},description:{color:"#aab4c7",fontSize:12,lineHeight:18},disclosure:{color:"#d5b978",fontSize:11,lineHeight:16},button:{backgroundColor:"#55c5a1",borderRadius:10,padding:13,alignItems:"center"},buttonOff:{backgroundColor:"#3a2028"},buttonText:{color:"#09110f",fontWeight:"900"},signOutButton:{borderWidth:1,borderColor:"#662e39",borderRadius:10,padding:13,alignItems:"center",marginTop:14},signOutText:{color:"#ff8c93",fontWeight:"900"},status:{color:"#55c5a1",fontSize:11},error:{color:"#ff8c93"},candidate:{borderTopWidth:1,borderTopColor:"#263247",paddingTop:12,gap:7},candidateName:{color:"#eef3ff",fontSize:15,fontWeight:"900"},candidateDetail:{color:"#8994aa",fontSize:10},amount:{color:"#55c5a1",fontSize:17,fontWeight:"900"},input:{borderWidth:1,borderColor:"#263247",borderRadius:10,padding:10,backgroundColor:"#0d1421",color:"#eef3ff"},accountChoices:{flexDirection:"row",flexWrap:"wrap",gap:6},accountChip:{paddingHorizontal:10,paddingVertical:7,borderRadius:14,backgroundColor:"#20293a"},accountChipSelected:{backgroundColor:"#55c5a1"},accountText:{color:"#eef3ff",fontSize:10,fontWeight:"700"},confirmButton:{backgroundColor:"#20293a",borderRadius:10,padding:11,alignItems:"center"},confirmText:{color:"#eef3ff",fontWeight:"800",fontSize:11},clear:{color:"#ff8c93",fontSize:11,textAlign:"center",paddingVertical:8}});
