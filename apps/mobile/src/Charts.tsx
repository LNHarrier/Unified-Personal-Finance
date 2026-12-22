import {useState}from "react";
import {Pressable,Text,View}from "react-native";
import Svg,{Circle,G,Line,Path,Rect,Text as SvgText}from "react-native-svg";

export type ChartSlice={label:string;value:number;color:string};
export type FinanceTrend={month:string;incomeMinor:number;expenseMinor:number;netCashFlowMinor:number;netWorthMinor:number};
export type DailySpend={date:string;expenseMinor:number};
const monthLabel=(value:string)=>new Date(`${value}-15T12:00:00.000Z`).toLocaleDateString("en-IN",{month:"short"});

export function DonutChart({items,total,format,colors,onSelect}:{items:ChartSlice[];total:number;format:(value:number)=>string;colors:{text:string;muted:string;border:string;surface:string;accent:string};onSelect?:(label:string)=>void}){
 const [active,setActive]=useState<string|null>(null);
 const valid=items.filter(item=>Number.isFinite(item.value)&&item.value>0),sum=valid.reduce((value,item)=>value+item.value,0);
 const circumference=2*Math.PI*66;
 let offset=0;
 return <View style={{alignItems:"center"}}>
  {sum>0?<Svg width={208}height={208}viewBox="0 0 184 184"accessibilityLabel={`Spending distribution. Total ${format(total)}.`}>
   <Circle cx={92}cy={92}r={66}fill="none"stroke={colors.border}strokeWidth={19}/>
   {valid.map(item=>{const length=item.value/sum*circumference,segmentOffset=offset;offset+=length;return <Circle key={item.label}cx={92}cy={92}r={66}fill="none"stroke={item.color}strokeWidth={active===item.label?24:19}strokeDasharray={`${length} ${circumference-length}`}strokeDashoffset={-segmentOffset}rotation={-90}origin="92, 92"onPress={()=>onSelect?.(item.label)}onPressIn={()=>setActive(item.label)}onPressOut={()=>setActive(null)}/>})}
   <G><SvgText x={92}y={87}textAnchor="middle"fill={colors.muted}fontSize={8}fontWeight="700">TOTAL</SvgText><SvgText x={92}y={105}textAnchor="middle"fill={colors.text}fontSize={12}fontWeight="800">{format(total)}</SvgText></G>
  </Svg>:<View style={{height:208,justifyContent:"center",alignItems:"center"}}><Text style={{color:colors.muted,fontSize:12}}>No spending data for this period.</Text></View>}
  {!!sum&&<View style={{width:"100%",gap:8,marginTop:8}}>{valid.map(item=><Pressable key={item.label}onPress={()=>onSelect?.(item.label)}onPressIn={()=>setActive(item.label)}onPressOut={()=>setActive(null)}style={{flexDirection:"row",alignItems:"center",gap:8,paddingVertical:3}}accessibilityRole="button"accessibilityLabel={`${item.label}: ${format(item.value)}`}><View style={{width:9,height:9,borderRadius:5,backgroundColor:item.color}}/><Text numberOfLines={1}style={{flex:1,color:colors.muted,fontSize:10}}>{item.label}</Text><Text style={{color:colors.text,fontSize:10,fontWeight:"700"}}>{format(item.value)}</Text></Pressable>)}</View>}
 </View>;
}

export function CashFlowChart({items,currency,format,colors}:{items:FinanceTrend[];currency:string;format:(value:number,currency:string)=>string;colors:{text:string;muted:string;border:string;positive:string;negative:string;accent:string}}){
 const [active,setActive]=useState<number|null>(null);
 const width=340,height=180,left=46,right=8,top=10,bottom=28,chartWidth=width-left-right,chartHeight=height-top-bottom;
 const maximum=Math.max(1,...items.flatMap(item=>[item.incomeMinor,item.expenseMinor])),step=items.length>1?chartWidth/items.length:chartWidth,barWidth=Math.min(14,step*.26);
 return <View>
  {items.length?<Svg width="100%"height={180}viewBox={`0 0 ${width} ${height}`}accessibilityLabel="Monthly income and expenses comparison">
   {[0,.5,1].map(tick=>{const y=top+chartHeight*(1-tick);return <G key={tick}><Line x1={left}x2={width-right}y1={y}y2={y}stroke={colors.border}strokeWidth={1}/><SvgText x={left-5}y={y+3}textAnchor="end"fill={colors.muted}fontSize={8}>{new Intl.NumberFormat("en-IN",{style:"currency",currency,notation:"compact",maximumFractionDigits:0}).format(maximum*tick/100)}</SvgText></G>})}
   {items.map((item,index)=>{const center=left+step*(index+.5),incomeHeight=item.incomeMinor/maximum*chartHeight,expenseHeight=item.expenseMinor/maximum*chartHeight;return <G key={item.month}onPress={()=>setActive(index)}accessibilityLabel={`${monthLabel(item.month)}. Income ${format(item.incomeMinor,currency)}. Expenses ${format(item.expenseMinor,currency)}.`}><Rect x={center-barWidth-1}y={top+chartHeight-incomeHeight}width={barWidth}height={Math.max(incomeHeight,1)}rx={4}fill={colors.positive}/><Rect x={center+1}y={top+chartHeight-expenseHeight}width={barWidth}height={Math.max(expenseHeight,1)}rx={4}fill={colors.negative}/><SvgText x={center}y={height-9}textAnchor="middle"fill={colors.muted}fontSize={8}>{monthLabel(item.month)}</SvgText></G>})}
  </Svg>:<Text style={{color:colors.muted,fontSize:11,paddingVertical:22}}>Monthly comparison will appear when posted activity is available.</Text>}
  {active!==null&&items[active]&&<Text style={{color:colors.text,fontSize:10,marginTop:4}}>{monthLabel(items[active]!.month)} · Income {format(items[active]!.incomeMinor,currency)} · Expenses {format(items[active]!.expenseMinor,currency)}</Text>}
  {!!items.length&&<View style={{flexDirection:"row",gap:14,marginTop:8}}><Text style={{color:colors.positive,fontSize:9}}>● Income</Text><Text style={{color:colors.negative,fontSize:9}}>● Expenses</Text></View>}
 </View>;
}

export function NetWorthChart({items,currency,format,colors}:{items:FinanceTrend[];currency:string;format:(value:number,currency:string)=>string;colors:{muted:string;border:string;accent:string;text:string;surface:string}}){
 const [active,setActive]=useState<number|null>(null);
 const width=340,height=165,left=12,right=12,top=14,bottom=24,chartWidth=width-left-right,chartHeight=height-top-bottom;
 const min=Math.min(0,...items.map(item=>item.netWorthMinor)),max=Math.max(1,...items.map(item=>item.netWorthMinor)),spread=max-min||1;
 const points=items.map((item,index)=>({x:left+(items.length>1?index/(items.length-1):.5)*chartWidth,y:top+chartHeight-(item.netWorthMinor-min)/spread*chartHeight,item}));
 const line=points.map((point,index)=>`${index?"L":"M"}${point.x},${point.y}`).join(" ");
 const area=points.length?`${line} L ${points[points.length-1]!.x},${top+chartHeight} L ${points[0]!.x},${top+chartHeight} Z`:"";
 return <View>
  {points.length?<Svg width="100%"height={165}viewBox={`0 0 ${width} ${height}`}accessibilityLabel="Month-end net worth reconstructed from posted ledger entries"><Line x1={left}x2={width-right}y1={top+chartHeight}y2={top+chartHeight}stroke={colors.border}strokeWidth={1}/><Path d={area}fill={colors.accent}fillOpacity={0.12}/><Path d={line}fill="none"stroke={colors.accent}strokeWidth={3}strokeLinecap="round"strokeLinejoin="round"/>{points.map((point,index)=><G key={point.item.month}onPress={()=>setActive(index)}accessibilityLabel={`${monthLabel(point.item.month)} closing net worth ${format(point.item.netWorthMinor,currency)}`}><Circle cx={point.x}cy={point.y}r={active===index?6:4}fill={colors.surface}stroke={colors.accent}strokeWidth={2}/><SvgText x={point.x}y={height-7}textAnchor="middle"fill={colors.muted}fontSize={8}>{monthLabel(point.item.month)}</SvgText></G>)}</Svg>:<Text style={{color:colors.muted,fontSize:11,paddingVertical:22}}>Historical balances will appear when posted ledger activity is available.</Text>}
  {active!==null&&points[active]&&<Text style={{color:colors.text,fontSize:10,marginTop:4}}>{monthLabel(points[active]!.item.month)} month-end net worth · {format(points[active]!.item.netWorthMinor,currency)}</Text>}
  {!!items.length&&<Text style={{color:colors.muted,fontSize:9,marginTop:6}}>Reconstructed from posted ledger entries; no estimated history.</Text>}
 </View>;
}

export function DailySpendChart({items,currency,format,colors}:{items:DailySpend[];currency:string;format:(value:number,currency:string)=>string;colors:{muted:string;border:string;negative:string;surface:string}}){
 const [active,setActive]=useState<number|null>(null);
 const width=340,height=160,left=42,right=8,top=10,bottom=24,chartWidth=width-left-right,chartHeight=height-top-bottom;
 const maximum=Math.max(1,...items.map(item=>item.expenseMinor));
 const points=items.map((item,index)=>({x:left+(items.length>1?index/(items.length-1):.5)*chartWidth,y:top+chartHeight-item.expenseMinor/maximum*chartHeight,item}));
 const line=points.map((point,index)=>`${index?"L":"M"}${point.x},${point.y}`).join(" ");
 const area=points.length?`${line} L ${points[points.length-1]!.x},${top+chartHeight} L ${points[0]!.x},${top+chartHeight} Z`:"";
 return <View>
  {points.length?<Svg width="100%"height={160}viewBox={`0 0 ${width} ${height}`}accessibilityLabel="Daily posted expenses for the last 30 days"><Line x1={left}x2={width-right}y1={top+chartHeight}y2={top+chartHeight}stroke={colors.border}strokeWidth={1}/><Path d={area}fill={colors.negative}fillOpacity={0.12}/><Path d={line}fill="none"stroke={colors.negative}strokeWidth={2.5}strokeLinecap="round"strokeLinejoin="round"/>{points.map((point,index)=>index%5===0||index===points.length-1?<G key={point.item.date}onPress={()=>setActive(index)}accessibilityLabel={`${point.item.date}: ${format(point.item.expenseMinor,currency)}`}><Circle cx={point.x}cy={point.y}r={active===index?5:3}fill={colors.surface}stroke={colors.negative}strokeWidth={2}/><SvgText x={point.x}y={height-6}textAnchor="middle"fill={colors.muted}fontSize={8}>{Number(point.item.date.slice(-2))}</SvgText></G>:null)}</Svg>:<Text style={{color:colors.muted,fontSize:11,paddingVertical:18}}>No expenses posted in the last 30 days.</Text>}
  {active!==null&&points[active]&&<Text style={{color:colors.muted,fontSize:10,marginTop:4}}>{points[active]!.item.date} · {format(points[active]!.item.expenseMinor,currency)}</Text>}
 </View>;
}
