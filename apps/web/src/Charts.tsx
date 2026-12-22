import {useId,useState} from "react";

type Slice={label:string;value:number;color:string};
type Trend={month:string;incomeMinor:number;expenseMinor:number;netCashFlowMinor:number;netWorthMinor:number};
type DailySpend={date:string;expenseMinor:number};
type HorizontalBarItem={label:string;values:number[]};

const monthLabel=(value:string)=>new Date(`${value}-15T12:00:00.000Z`).toLocaleDateString("en-IN",{month:"short"});
const compactMoney=(minor:number,currency:string)=>new Intl.NumberFormat("en-IN",{style:"currency",currency,notation:"compact",maximumFractionDigits:1}).format(minor/100);

export function DonutChart({items,total,currency,format,selected,onSelect}:{items:Slice[];total:number;currency:string;format:(value:number,currency:string)=>string;selected?:string|null;onSelect?:(label:string)=>void}){
  const [active,setActive]=useState<string|null>(null);
  const valid=items.filter(item=>Number.isFinite(item.value)&&item.value>0);
  const sum=valid.reduce((value,item)=>value+item.value,0);
  const circumference=2*Math.PI*72;
  let accumulated=0;
  const focus=active??selected??null;
  return <div className="donut-chart">
    {sum>0?<svg viewBox="0 0 200 200"role="img"aria-label={`Spending distribution. Total ${format(total,currency)}.`}>
      <circle cx="100"cy="100"r="72"fill="none"stroke="var(--border)"strokeWidth="22"/>
      {valid.map(item=>{
        const length=item.value/sum*circumference;
        const offset=accumulated;
        accumulated+=length;
        return <circle key={item.label}cx="100"cy="100"r="72"fill="none"stroke={item.color}strokeWidth={focus===item.label?27:22}strokeDasharray={`${length} ${circumference-length}`}strokeDashoffset={-offset}transform="rotate(-90 100 100)"tabIndex={0}role="button"aria-label={`${item.label}: ${format(item.value,currency)}`}onFocus={()=>setActive(item.label)}onBlur={()=>setActive(null)}onMouseEnter={()=>setActive(item.label)}onMouseLeave={()=>setActive(null)}onClick={()=>onSelect?.(item.label)}onKeyDown={event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();onSelect?.(item.label)}}}><title>{item.label}: {format(item.value,currency)}</title></circle>;
      })}
      <text x="100"y="94"textAnchor="middle"className="donut-total-label">TOTAL SPENDING</text>
      <text x="100"y="117"textAnchor="middle"className="donut-total-value">{format(total,currency)}</text>
    </svg>:<div className="chart-empty"><span>No spending data</span><small>Posted expenses will appear here.</small></div>}
    {sum>0&&<div className="chart-legend"aria-label="Chart legend">{valid.map(item=><button type="button"key={item.label}className={focus===item.label?"selected":""}onMouseEnter={()=>setActive(item.label)}onMouseLeave={()=>setActive(null)}onFocus={()=>setActive(item.label)}onBlur={()=>setActive(null)}onClick={()=>onSelect?.(item.label)}><i style={{background:item.color}}/><span>{item.label}</span><b>{format(item.value,currency)}</b></button>)}</div>}
  </div>;
}

export function CashFlowChart({items,currency,format}:{items:Trend[];currency:string;format:(value:number,currency:string)=>string}){
  const [active,setActive]=useState<number|null>(null);
  const width=640,height=250,left=56,right=18,top=16,bottom=42;
  const chartWidth=width-left-right,chartHeight=height-top-bottom;
  const maximum=Math.max(1,...items.flatMap(item=>[item.incomeMinor,item.expenseMinor]));
  const step=items.length>1?chartWidth/items.length:chartWidth;
  const barWidth=Math.min(24,step*.26);
  const tickValues=[0,.5,1];
  return <div className="chart-plot">
    {items.length?<svg viewBox={`0 0 ${width} ${height}`}role="img"aria-label="Monthly income and expenses comparison">
      {tickValues.map(tick=>{const y=top+chartHeight*(1-tick);return <g key={tick}><line x1={left}x2={width-right}y1={y}y2={y}className="chart-gridline"/><text x={left-8}y={y+4}textAnchor="end"className="chart-axis-label">{compactMoney(maximum*tick,currency)}</text></g>})}
      {items.map((item,index)=>{
        const center=left+step*(index+.5),incomeHeight=item.incomeMinor/maximum*chartHeight,expenseHeight=item.expenseMinor/maximum*chartHeight;
        return <g key={item.month}onMouseEnter={()=>setActive(index)}onMouseLeave={()=>setActive(null)}tabIndex={0}role="group"aria-label={`${monthLabel(item.month)}: income ${format(item.incomeMinor,currency)}, expenses ${format(item.expenseMinor,currency)}`}onFocus={()=>setActive(index)}onBlur={()=>setActive(null)}>
          <rect x={center-barWidth-2}y={top+chartHeight-incomeHeight}width={barWidth}height={Math.max(incomeHeight,1)}rx="5"className="chart-income-bar"/>
          <rect x={center+2}y={top+chartHeight-expenseHeight}width={barWidth}height={Math.max(expenseHeight,1)}rx="5"className="chart-expense-bar"/>
          <text x={center}y={height-14}textAnchor="middle"className="chart-axis-label">{monthLabel(item.month)}</text>
        </g>;
      })}
    </svg>:<div className="chart-empty"><span>Not enough history yet</span><small>Monthly comparisons appear when transactions are available.</small></div>}
    {active!==null&&items[active]&&<div className="chart-tooltip"role="status"><b>{monthLabel(items[active].month)}</b><span><i className="income-key"/>Income {format(items[active].incomeMinor,currency)}</span><span><i className="expense-key"/>Expenses {format(items[active].expenseMinor,currency)}</span></div>}
    {items.length>0&&<div className="chart-inline-legend"><span><i className="income-key"/>Income</span><span><i className="expense-key"/>Expenses</span></div>}
  </div>;
}

export function NetWorthChart({items,currency,format}:{items:Trend[];currency:string;format:(value:number,currency:string)=>string}){
  const [active,setActive]=useState<number|null>(null);
  const gradientId=useId().replace(/:/g,"");
  const width=640,height=220,left=58,right=16,top=16,bottom=36;
  const chartWidth=width-left-right,chartHeight=height-top-bottom;
  const min=Math.min(0,...items.map(item=>item.netWorthMinor)),max=Math.max(1,...items.map(item=>item.netWorthMinor));
  const spread=max-min||1;
  const points=items.map((item,index)=>({x:left+(items.length>1?index/(items.length-1):.5)*chartWidth,y:top+chartHeight-(item.netWorthMinor-min)/spread*chartHeight,item}));
  const line=points.map((point,index)=>`${index?"L":"M"}${point.x},${point.y}`).join(" ");
  const area=points.length?`${line} L ${points[points.length-1]!.x},${top+chartHeight} L ${points[0]!.x},${top+chartHeight} Z`:"";
  return <div className="chart-plot">
    {points.length?<svg viewBox={`0 0 ${width} ${height}`}role="img"aria-label="Net worth at each month end, reconstructed from posted ledger entries">
      <defs><linearGradient id={gradientId}x1="0"x2="0"y1="0"y2="1"><stop offset="0%"stopColor="var(--accent)"stopOpacity=".25"/><stop offset="100%"stopColor="var(--accent)"stopOpacity="0"/></linearGradient></defs>
      <line x1={left}x2={width-right}y1={top+chartHeight}y2={top+chartHeight}className="chart-gridline"/>
      <path d={area}fill={`url(#${gradientId})`}/>
      <path d={line}fill="none"stroke="var(--accent)"strokeWidth="3"strokeLinecap="round"strokeLinejoin="round"/>
      {points.map((point,index)=><g key={point.item.month}tabIndex={0}role="img"aria-label={`${monthLabel(point.item.month)} closing net worth ${format(point.item.netWorthMinor,currency)}`}onMouseEnter={()=>setActive(index)}onMouseLeave={()=>setActive(null)}onFocus={()=>setActive(index)}onBlur={()=>setActive(null)}><circle cx={point.x}cy={point.y}r={active===index?7:4}fill="var(--surface)"stroke="var(--accent)"strokeWidth="3"/><text x={point.x}y={height-12}textAnchor="middle"className="chart-axis-label">{monthLabel(point.item.month)}</text></g>)}
    </svg>:<div className="chart-empty"><span>No historical balance data</span><small>Balances will appear after posted ledger activity.</small></div>}
    {active!==null&&points[active]&&<div className="chart-tooltip"role="status"><b>{monthLabel(points[active]!.item.month)} closing net worth</b><span>{format(points[active]!.item.netWorthMinor,currency)}</span></div>}
  </div>;
}

export function DailySpendChart({items,currency,format}:{items:DailySpend[];currency:string;format:(value:number,currency:string)=>string}){
  const [active,setActive]=useState<number|null>(null);
  const width=640,height=220,left=56,right=18,top=15,bottom=32,chartWidth=width-left-right,chartHeight=height-top-bottom;
  const maximum=Math.max(1,...items.map(item=>item.expenseMinor));
  const points=items.map((item,index)=>({x:left+(items.length>1?index/(items.length-1):.5)*chartWidth,y:top+chartHeight-item.expenseMinor/maximum*chartHeight,item}));
  const line=points.map((point,index)=>`${index?"L":"M"}${point.x},${point.y}`).join(" ");
  const area=points.length?`${line} L ${points[points.length-1]!.x},${top+chartHeight} L ${points[0]!.x},${top+chartHeight} Z`:"";
  const gradientId=useId().replace(/:/g,"");
  return <div className="chart-plot">
    {points.length?<svg viewBox={`0 0 ${width} ${height}`}role="img"aria-label="Daily posted expenses for the last 30 days">
      <defs><linearGradient id={gradientId}x1="0"x2="0"y1="0"y2="1"><stop offset="0%"stopColor="var(--negative)"stopOpacity=".2"/><stop offset="100%"stopColor="var(--negative)"stopOpacity="0"/></linearGradient></defs>
      {[0,.5,1].map(tick=>{const y=top+chartHeight*(1-tick);return <g key={tick}><line x1={left}x2={width-right}y1={y}y2={y}className="chart-gridline"/><text x={left-8}y={y+4}textAnchor="end"className="chart-axis-label">{compactMoney(maximum*tick,currency)}</text></g>})}
      <path d={area}fill={`url(#${gradientId})`}/><path d={line}fill="none"stroke="var(--negative)"strokeWidth="3"strokeLinecap="round"strokeLinejoin="round"/>
      {points.map((point,index)=>index%5===0||index===points.length-1?<g key={point.item.date}tabIndex={0}role="img"aria-label={`${point.item.date}: ${format(point.item.expenseMinor,currency)}`}onMouseEnter={()=>setActive(index)}onMouseLeave={()=>setActive(null)}onFocus={()=>setActive(index)}onBlur={()=>setActive(null)}><circle cx={point.x}cy={point.y}r={active===index?6:3}fill="var(--surface)"stroke="var(--negative)"strokeWidth="2"/><text x={point.x}y={height-10}textAnchor="middle"className="chart-axis-label">{new Date(`${point.item.date}T12:00:00`).getDate()}</text></g>:null)}
    </svg>:<div className="chart-empty"><span>No spending data</span><small>Posted expenses from the last 30 days appear here.</small></div>}
    {active!==null&&points[active]&&<div className="chart-tooltip"role="status"><b>{points[active]!.item.date}</b><span>{format(points[active]!.item.expenseMinor,currency)}</span></div>}
  </div>;
}

export function HorizontalBarChart({items,series,format}:{items:HorizontalBarItem[];series:Array<{label:string;color:string}>;format:(value:number)=>string}){
  const [active,setActive]=useState<string|null>(null);
  const valid=items.filter(item=>item.values.some(value=>Number.isFinite(value)&&value>0));
  const width=640,rowHeight=series.length>1?58:42,height=Math.max(100,valid.length*rowHeight+14),labelWidth=170,barWidth=width-labelWidth-112;
  const maximum=Math.max(1,...valid.flatMap(item=>item.values));
  return <div className="chart-plot">
    {valid.length?<svg viewBox={`0 0 ${width} ${height}`}role="img"aria-label={`${series.map(item=>item.label).join(" versus ")} horizontal comparison chart`}>
      {valid.map((item,index)=>{const y=index*rowHeight+8;return <g key={item.label}tabIndex={0}role="group"aria-label={`${item.label}: ${item.values.map((value,seriesIndex)=>`${series[seriesIndex]?.label} ${format(value)}`).join(", ")}`}onMouseEnter={()=>setActive(item.label)}onMouseLeave={()=>setActive(null)}onFocus={()=>setActive(item.label)}onBlur={()=>setActive(null)}>
        <text x="8"y={y+15}className="chart-axis-label">{item.label.length>22?`${item.label.slice(0,20)}…`:item.label}</text>
        {item.values.map((value,seriesIndex)=>{const itemY=y+seriesIndex*19;return <g key={`${item.label}-${seriesIndex}`}><rect x={labelWidth}y={itemY}width={barWidth}height="10"rx="5"className="chart-track"/><rect x={labelWidth}y={itemY}width={barWidth*Math.max(0,value)/maximum}height="10"rx="5"fill={series[seriesIndex]?.color}/><text x={width-6}y={itemY+9}textAnchor="end"className="chart-axis-label">{format(value)}</text></g>})}
      </g>})}
    </svg>:<div className="chart-empty"><span>No account balances available</span><small>Linked account amounts will appear here.</small></div>}
    {active&&<div className="chart-tooltip"role="status"><b>{active}</b><span>{valid.find(item=>item.label===active)?.values.map((value,index)=>`${series[index]?.label}: ${format(value)}`).join(" · ")}</span></div>}
    {!!valid.length&&<div className="chart-inline-legend">{series.map(item=><span key={item.label}><i style={{background:item.color}}/>{item.label}</span>)}</div>}
  </div>;
}
