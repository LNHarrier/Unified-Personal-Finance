import {createContext,useContext,useEffect,useMemo,useState,type ReactNode} from "react";
import * as SecureStore from "expo-secure-store";

export type ThemeMode="light"|"dark";
export type ThemeColors={
  background:string;surface:string;surfaceRaised:string;surfaceSoft:string;input:string;
  text:string;textSecondary:string;muted:string;subtle:string;border:string;borderStrong:string;
  accent:string;accentSoft:string;accentText:string;positive:string;positiveSoft:string;
  negative:string;negativeSoft:string;warning:string;warningSoft:string;blue:string;blueSoft:string;
};

const palettes:Record<ThemeMode,ThemeColors>={
  light:{
    background:"#f4f7fb",surface:"#ffffff",surfaceRaised:"#ffffff",surfaceSoft:"#f8fafc",input:"#f7f9fc",
    text:"#152238",textSecondary:"#4d5c70",muted:"#77869a",subtle:"#98a4b3",border:"#e4eaf1",borderStrong:"#d4dde8",
    accent:"#147b65",accentSoft:"#e7f4ef",accentText:"#0e604e",positive:"#108064",positiveSoft:"#e8f6ef",
    negative:"#c94f5e",negativeSoft:"#fff0f1",warning:"#a86b14",warningSoft:"#fff5e4",blue:"#5569b9",blueSoft:"#eff2ff"
  },
  dark:{
    background:"#0b1220",surface:"#121c2b",surfaceRaised:"#172335",surfaceSoft:"#182537",input:"#0e1928",
    text:"#eef4fb",textSecondary:"#c1cede",muted:"#96a5b9",subtle:"#74849a",border:"#26364a",borderStrong:"#34465c",
    accent:"#62d2ad",accentSoft:"#17382f",accentText:"#a9f0d1",positive:"#66d5ae",positiveSoft:"#17382f",
    negative:"#ff8c98",negativeSoft:"#3a202c",warning:"#f2c46f",warningSoft:"#3a2d1b",blue:"#a6b5ff",blueSoft:"#222c49"
  }
};

type ThemeContextValue={mode:ThemeMode;colors:ThemeColors;toggleTheme:()=>Promise<void>;preferenceError:string};
const ThemeContext=createContext<ThemeContextValue|null>(null);

export function ThemeProvider({children}:{children:ReactNode}){
  const [mode,setMode]=useState<ThemeMode>("light");
  const [preferenceError,setPreferenceError]=useState("");
  useEffect(()=>{
    let active=true;
    void SecureStore.getItemAsync("finova_theme")
      .then(value=>{if(active&&(value==="light"||value==="dark"))setMode(value)})
      .catch(()=>{if(active)setPreferenceError("Saved appearance could not be loaded; using the light theme.")});
    return()=>{active=false};
  },[]);
  const toggleTheme=async()=>{
    const next=mode==="light"?"dark":"light";
    setMode(next);
    setPreferenceError("");
    try{await SecureStore.setItemAsync("finova_theme",next)}
    catch{setPreferenceError("Theme changed for this session, but could not be saved on this device.")}
  };
  const value=useMemo(()=>({mode,colors:palettes[mode],toggleTheme,preferenceError}),[mode,preferenceError]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useFinovaTheme(){
  const value=useContext(ThemeContext);
  if(!value)throw new Error("useFinovaTheme must be used within ThemeProvider");
  return value;
}

export function useFinovaStyles<T>(createStyles:(colors:ThemeColors)=>T):T{
  const {colors}=useFinovaTheme();
  return useMemo(()=>createStyles(colors),[colors]);
}

export function adaptThemeColors<T>(styles:T,colors:ThemeColors):T{
  const aliases:Record<string,keyof ThemeColors>={
    "#090c14":"background","#111827":"surface","#0d1421":"input",
    "#1d2638":"border","#20293a":"surfaceSoft","#263247":"borderStrong",
    "#eef3ff":"text","#cbd3e5":"textSecondary","#aeb8cf":"textSecondary","#aab4c7":"textSecondary",
    "#8994aa":"muted","#69748a":"subtle","#55c5a1":"accent","#09110f":"accentText",
    "#9ce8c0":"positive","#18352f":"positiveSoft","#ff8c93":"negative","#ff737d":"negative",
    "#3a2028":"negativeSoft","#d5b978":"warning","#f0b45a":"warning","#8da7ff":"blue",
    "#eff2ff":"blueSoft","#dce2ff":"border","#152238":"text","#4d5c70":"textSecondary",
    "#5569b9":"blue","#222c49":"blueSoft","#a6b5ff":"blue","#662e39":"negativeSoft"
  };
  const visit=(value:unknown):unknown=>{
    if(Array.isArray(value))return value.map(visit);
    if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,visit(item)]));
    if(typeof value==="string"){
      const key=aliases[value.toLowerCase()];
      return key?colors[key]:value;
    }
    return value;
  };
  return visit(styles) as T;
}
