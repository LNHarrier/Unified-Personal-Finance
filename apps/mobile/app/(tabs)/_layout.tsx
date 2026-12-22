import {Tabs} from "expo-router";
import {Ionicons} from "@expo/vector-icons";
import {useFinovaTheme}from "../../src/theme";

export default function TabsLayout(){
  const {colors}=useFinovaTheme();
  return <Tabs screenOptions={{
    headerShown:false,
    tabBarActiveTintColor:colors.accent,
    tabBarInactiveTintColor:colors.muted,
    tabBarStyle:{height:72,paddingTop:7,paddingBottom:8,backgroundColor:colors.surface,borderTopWidth:1,borderTopColor:colors.border},
    tabBarLabelStyle:{fontSize:10,fontWeight:"800"},
    tabBarItemStyle:{minHeight:52}
  }}>
    <Tabs.Screen name="index"options={{title:"Home",tabBarIcon:({color,size})=> <Ionicons name="home-outline"size={size}color={color}/>}}/>
    <Tabs.Screen name="transactions"options={{title:"Activity",tabBarIcon:({color,size})=> <Ionicons name="swap-horizontal-outline"size={size}color={color}/>}}/>
    <Tabs.Screen name="add"options={{title:"Add",tabBarLabelStyle:{fontSize:10,fontWeight:"900"},tabBarIcon:({color,size})=> <Ionicons name="add-circle"size={size+5}color={color}/>}}/>
    <Tabs.Screen name="budgets"options={{title:"Budgets",tabBarIcon:({color,size})=> <Ionicons name="pie-chart-outline"size={size}color={color}/>}}/>
    <Tabs.Screen name="more"options={{title:"More",tabBarIcon:({color,size})=> <Ionicons name="ellipsis-horizontal"size={size}color={color}/>}}/>
    <Tabs.Screen name="accounts"options={{href:null}}/>
    <Tabs.Screen name="reports"options={{href:null}}/>
    <Tabs.Screen name="finance-tools"options={{href:null}}/>
  </Tabs>;
}
