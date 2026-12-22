import {useEffect,useState} from "react";
import {ActivityIndicator,Pressable,SafeAreaView,StyleSheet,Text,TextInput,View} from "react-native";
import {router} from "expo-router";
import * as SecureStore from "expo-secure-store";
import {adaptThemeColors,useFinovaStyles,useFinovaTheme}from "../src/theme";

const API_URL=process.env.EXPO_PUBLIC_API_URL??"https://unified-personal-finance.onrender.com";
type Mode="login"|"register";

export default function Login(){
  const {colors}=useFinovaTheme();
  const styles=useFinovaStyles(theme=>adaptThemeColors(baseStyles,theme));
  const [mode,setMode]=useState<Mode>("login"),[phoneNumber,setPhoneNumber]=useState(""),[displayName,setDisplayName]=useState("");
  const [email,setEmail]=useState(""),[password,setPassword]=useState("");
  const [error,setError]=useState(""),[checking,setChecking]=useState(true),[saving,setSaving]=useState(false);

  useEffect(()=>{
    let active=true;
    void SecureStore.getItemAsync("finova_token").then(async(token)=>{
      if(!token){if(active)setChecking(false);return;}
      const response=await fetch(`${API_URL}/api/v1/users/me`,{headers:{Authorization:`Bearer ${token}`}});
      if(response.ok&&active)router.replace("/(tabs)");
      else if(response.status===401)await SecureStore.deleteItemAsync("finova_token");
      if(active)setChecking(false);
    }).catch(()=>{if(active)setChecking(false)});
    return()=>{active=false};
  },[]);

  const submit=async()=>{
    if(saving)return;
    setSaving(true);setError("");
    try{
      const response=await fetch(`${API_URL}/api/v1/auth/${mode}`,{
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify(mode==="register"?{displayName,phoneNumber,email,password}:{email,password})
      });
      const body=await response.json();
      if(!response.ok)throw new Error(body.message??(mode==="register"?"Registration failed.":"Sign-in failed."));
      await SecureStore.setItemAsync("finova_token",body.token);
      router.replace("/(tabs)");
    }catch(cause){
      setError(cause instanceof Error?cause.message:"Authentication failed");
    }finally{
      setSaving(false);
    }
  };
  const switchMode=(next:Mode)=>{setMode(next);setError("")};

  if(checking)return <SafeAreaView style={styles.safe}><ActivityIndicator color={colors.accent}/></SafeAreaView>;
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.brand}>
        <View style={styles.mark}><Text style={styles.markText}>F</Text></View>
        <Text style={styles.brandName}>Finova</Text>
      </View>
      <View style={styles.hero}>
        <Text style={styles.title}>{mode==="register"?"Create your account":"Welcome back"}</Text>
        <Text style={styles.subtitle}>{mode==="register"?"Register with your name, mobile number, email and password.":"Sign in with your email and password."}</Text>
      </View>
      <View style={styles.form}>
        {mode==="register"&&<>
          <TextInput placeholder="Full name"value={displayName}onChangeText={setDisplayName}maxLength={100}autoComplete="name"style={styles.input}/>
          <TextInput placeholder="Mobile number (+919876543210)"keyboardType="phone-pad"value={phoneNumber}onChangeText={setPhoneNumber}autoComplete="tel"style={styles.input}/>
        </>}
        <TextInput placeholder="Email"autoCapitalize="none"autoComplete="email"keyboardType="email-address"value={email}onChangeText={setEmail}style={styles.input}/>
        <TextInput placeholder={mode==="register"?"Password (12+ characters)":"Password"}secureTextEntry autoComplete={mode==="register"?"new-password":"current-password"}value={password}onChangeText={setPassword}maxLength={128}style={styles.input}/>
        {mode==="register"&&<Text style={styles.subtitle}>Your mobile number is saved as unverified contact information. No SMS verification is sent. Passwords are limited to 72 UTF-8 bytes.</Text>}
        {error&&<Text style={styles.error}>{error}</Text>}
        <Pressable style={styles.button}onPress={submit}disabled={saving}>
          <Text style={styles.buttonText}>{saving?"Please wait...":mode==="register"?"Create account":"Sign in"}</Text>
        </Pressable>
        <Pressable onPress={()=>switchMode(mode==="login"?"register":"login")}>
          <Text style={styles.switch}>{mode==="login"?"New here? Create an account":"Already registered? Sign in"}</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const baseStyles=StyleSheet.create({
  safe:{flex:1,backgroundColor:"#090c14",padding:24,justifyContent:"center"},
  brand:{alignItems:"center",marginBottom:22},
  mark:{width:48,height:48,borderRadius:24,borderWidth:2,borderColor:"#55c5a1",alignItems:"center",justifyContent:"center"},
  markText:{color:"#55c5a1",fontSize:22,fontWeight:"900"},
  brandName:{color:"#eef3ff",fontSize:28,fontWeight:"900",marginTop:8},
  hero:{marginBottom:18},
  title:{color:"#eef3ff",fontSize:28,fontWeight:"900",textAlign:"center"},
  subtitle:{color:"#8994aa",textAlign:"center",marginTop:6},
  form:{backgroundColor:"#111827",borderRadius:18,borderWidth:1,borderColor:"#1d2638",padding:16,gap:10},
  input:{borderWidth:1,borderColor:"#263247",borderRadius:10,padding:12,backgroundColor:"#0d1421",color:"#eef3ff"},
  error:{color:"#ff8c93"},
  button:{backgroundColor:"#55c5a1",borderRadius:10,padding:14,alignItems:"center"},
  buttonText:{color:"#09110f",fontWeight:"900"},
  switch:{color:"#55c5a1",textAlign:"center",fontWeight:"800",padding:8}
});
