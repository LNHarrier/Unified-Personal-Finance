import {SafeAreaView,StyleSheet,View}from "react-native";
import {TransactionEntryForm}from "../../src/TransactionEntryForm";
import {useFinovaStyles,adaptThemeColors}from "../../src/theme";

export default function AddTransaction(){
  const styles=useFinovaStyles(colors=>adaptThemeColors(baseStyles,colors));
  return <SafeAreaView style={styles.safe}><View style={styles.content}><TransactionEntryForm/></View></SafeAreaView>;
}

const baseStyles=StyleSheet.create({safe:{flex:1,backgroundColor:"#090c14"},content:{flex:1,paddingHorizontal:18,paddingTop:16}});
