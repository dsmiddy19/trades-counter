"use strict";
// Independent historical replay of the rolling 15m study.
// Never reads future trades for entry/technical calculations. Not live browser signals.
process.env.TZ="America/New_York";
const {calculateMacd,calculateRsi,calculateCmf}=require("./indicators.cjs");
const MIN=60000, WINDOW=15*MIN, HORIZON=30*MIN;
const CONFIG=Object.freeze({threshold:1.65,dominant:1000,filterUsd:1000,minFiltered:10,tp:.5,sl:1.5,fee:.06,slip:.02});
function session(date){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw Error("Expected YYYY-MM-DD");
  const [y,m,d]=date.split("-").map(Number);
  const at=(h,min=0)=>new Date(y,m-1,d,h,min).getTime();
  if(localDate(at(9))!==date)throw Error("Invalid date");
  if([0,6].includes(new Date(at(9)).getDay()))throw Error("Weekday sessions only");
  return {date,start:at(9),open:at(9,30),riskEnd:at(10,15),close:at(16),end:at(16,30)};
}
function localDate(ts){const d=new Date(ts);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-")}
function normalize(row){
  const t={id:Number(row.trade_id),ts:Date.parse(row.time),price:Number(row.price),qty:Number(row.size),buy:row.side==="sell"};
  if(!Number.isSafeInteger(t.id)||t.id<=0||!Number.isFinite(t.ts)||!Number.isFinite(t.price)||t.price<=0||!Number.isFinite(t.qty)||t.qty<=0||!["buy","sell"].includes(row.side))throw Error("Invalid execution");
  return t;
}
function coverage(rows,bounds){
  const unique=new Map();let conflicts=0,duplicates=0,invalid=0;
  for(const row of rows){
    let t;try{t=normalize(row)}catch{invalid++;continue}
    const old=unique.get(t.id);
    if(old){duplicates++;if(old.ts!==t.ts||old.price!==t.price||old.qty!==t.qty||old.buy!==t.buy)conflicts++}
    else unique.set(t.id,t);
  }
  const sorted=[...unique.values()].sort((a,b)=>a.id-b.id);
  // A witness on each side is required. The ID chain between them must be complete.
  let lo=-1,hi=-1;
  for(let i=0;i<sorted.length;i++){
    if(sorted[i].ts<bounds.start)lo=i;
    if(hi<0&&sorted[i].ts>bounds.end)hi=i;
  }
  const tape=lo>=0&&hi>lo?sorted.slice(lo,hi+1):[];
  let missing=0,timeInversions=0;
  for(let i=1;i<tape.length;i++){
    missing+=Math.max(0,tape[i].id-tape[i-1].id-1);
    if(tape[i].ts<tape[i-1].ts)timeInversions++;
  }
  return {ok:tape.length>1&&!missing&&!timeInversions&&!conflicts&&!invalid,
    startWitness:lo>=0,endWitness:hi>=0,duplicates,conflicts,invalid,missing,timeInversions,
    count:tape.length,tape};
}
function ratio(b,s){return b&&s?(b>=s?b/s:-s/b):b?Infinity:s?-Infinity:0}
function side(r){return r>=CONFIG.threshold?"BUY":r<=-CONFIG.threshold?"SELL":null}
function ready(r,b,s,n=Infinity){const d=side(r);return d&&Number.isFinite(r)&&(d==="BUY"?b:s)>=CONFIG.dominant&&n>=CONFIG.minFiltered?d:null}
function macroStatus(now,snapshots){
  const snap=snapshots.filter(s=>s.at<=now).at(-1);
  if(!snap||!Array.isArray(snap.events)||!snap.events.length)return "UNKNOWN";
  const events=snap.events.filter(e=>e&&e.date).map(e=>({...e,ts:Date.parse(e.date)})).filter(e=>Number.isFinite(e.ts));
  if(!events.length||Math.max(...events.map(e=>e.ts))<now-24*60*MIN)return "UNKNOWN";
  for(const e of events){
    if(e.country!=="USD"||localDate(e.ts)!==localDate(now))continue;
    const dt=new Date(e.ts);if(dt.getHours()*60+dt.getMinutes()>960)continue;
    const major=/Powell|Fed Chair|FOMC.*(?:Statement|Minutes|Rate)|Federal Funds Rate|President Trump|Treasury Secretary|Jackson Hole/i.test(e.title||"");
    if(!major&&e.impact!=="High")continue;
    const delta=(e.ts-now)/MIN;
    if(delta<=(major?240:60)&&delta>=-30)return "BLOCK";
  }
  return "CLEAR";
}
function votes(bars,now){
  // Historical completed bars + current partial bar reconstructed solely from past executions.
  const used=bars.filter(b=>b.ts>=Math.floor((now-120*WINDOW)/WINDOW)*WINDOW&&b.ts<=now).slice(-121);
  if(used.length<36||now-used.at(-1).ts>2*WINDOW)return null;
  for(let i=1;i<used.length;i++)if(used[i].ts-used[i-1].ts!==WINDOW)return null;
  const closes=used.map(b=>b.close),m=calculateMacd(closes),r=calculateRsi(closes,14),c=calculateCmf(used,20);
  if(![m.macd,m.signal,r,c].every(Number.isFinite))return null;
  const v=[Math.sign(m.macd-m.signal),r>=52?1:r<=48?-1:0,c>=.05?1:c<=-.05?-1:0];
  return {buy:v.filter(x=>x===1).length,sell:v.filter(x=>x===-1).length,macd:m.macd,signal:m.signal,rsi:r,cmf:c};
}
function evaluatePath(tape,entry,index){
  const sign=entry.side==="BUY"?1:-1;
  let mfe=0,mae=0,last=entry.price,exitAt=entry.at+HORIZON,status="timeout";
  for(let i=index;i<tape.length;i++){
    const t=tape[i];
    if(t.ts<=entry.at)continue;
    if(t.ts>exitAt)break;
    last=t.price;
    const move=sign*(last/entry.price-1)*100;
    mfe=Math.max(mfe,move);mae=Math.min(mae,move);
    if(move>=CONFIG.tp-1e-9||move<=-CONFIG.sl+1e-9){
      status=move>=CONFIG.tp-1e-9?"tp":"sl";exitAt=t.ts;break;
    }
  }
  const gross=sign*(last/entry.price-1)*100,cost=(CONFIG.fee+CONFIG.slip)*(1+last/entry.price);
  return {status,exitAt,exit:last,mfe,mae,gross,cost,net:gross-cost};
}
function replay(tape,bounds,history=[],macro=[]){
  if(tape[0]?.ts>=bounds.start||tape.at(-1)?.ts<=bounds.end)throw Error("Coverage witnesses missing");
  const bars=history.filter(b=>b.ts<bounds.start).sort((a,b)=>a.ts-b.ts);
  const samples=[],crossings=[],qualified=[],baseline=[];
  let left=0,right=0,b=0,s=0,lb=0,ls=0,nl=0,pv=0,tech=null,previous={all:null,large:null,action:null},activeUntil=0;
  let above={all:0,large:0};
  function adjust(t,sign){
    if(t.buy)b+=sign*t.qty;else s+=sign*t.qty;
    if(t.qty*t.price>=CONFIG.filterUsd){nl+=sign;if(t.buy)lb+=sign*t.qty;else ls+=sign*t.qty}
    pv+=sign*t.qty*t.price;
  }
  function candle(t){
    if(t.ts<bounds.start)return;
    const ts=Math.floor(t.ts/WINDOW)*WINDOW;
    const last=bars.at(-1);
    if(last?.ts===ts){last.low=Math.min(last.low,t.price);last.high=Math.max(last.high,t.price);last.close=t.price;last.volume+=t.qty}
    else bars.push({ts,low:t.price,high:t.price,open:t.price,close:t.price,volume:t.qty});
    if(bars.length>130)bars.shift();
  }
  const get=(now,lag)=>samples[Math.round((now-lag-bounds.start)/1000)];
  for(let now=bounds.start;now<=bounds.end;now+=1000){
    let incomingBuy=0,incomingSell=0,outgoingBuy=0,outgoingSell=0;
    while(right<tape.length&&tape[right].ts<=now){const t=tape[right++];adjust(t,1);candle(t);if(t.buy)incomingBuy+=t.qty;else incomingSell+=t.qty}
    while(left<right&&tape[left].ts<now-WINDOW){const t=tape[left++];adjust(t,-1);if(t.buy)outgoingBuy+=t.qty;else outgoingSell+=t.qty}
    // Eliminate negligible subtraction residue without altering meaningful volumes.
    const B=Math.max(0,b),S=Math.max(0,s),LB=Math.max(0,lb),LS=Math.max(0,ls);
    const r=ratio(B,S),lr=ratio(LB,LS),last=tape[right-1],vwap=(B+S)>0?pv/(B+S):null;
    const fresh=last&&now-last.ts<=30000;
    const complete=now>=bounds.start+WINDOW&&fresh;
    const a=complete?ready(r,B,S):null,l=complete?ready(lr,LB,LS,nl):null;
    above.all=a&&a===previous.all?above.all+1:a?1:0;
    above.large=l&&l===previous.large?above.large+1:l?1:0;
    if((now-bounds.start)%30000===0)tech=votes(bars,now);
    const macroState=macroStatus(now,macro);
    const inSession=now>=bounds.open&&now<bounds.close;
    const need=now<bounds.riskEnd?3:2;
    const flow=complete&&side(r)&&(side(r)==="BUY"?B:S)>=CONFIG.dominant?side(r):null;
    const action=inSession&&flow&&tech&&macroState==="CLEAR"&&(flow==="BUY"?tech.buy:tech.sell)>=need?flow:null;
    const sample={at:now,price:last?.price??null,vwap,ratio:Number.isFinite(r)?r:null,largeRatio:Number.isFinite(lr)?lr:null,
      buy:B,sell:S,filteredBuy:LB,filteredSell:LS,aboveAllSeconds:above.all,aboveLargeSeconds:above.large,
      incomingBuy,incomingSell,outgoingBuy,outgoingSell,all:a,large:l,complete:!!complete,technicalReady:!!tech,macroReady:macroState!=="UNKNOWN"};
    samples.push(sample);
    function entry(mode,dir){
      const lag1=get(now,MIN),lag3=get(now,3*MIN),lag5=get(now,5*MIN);
      const minute=samples.slice(Math.max(0,samples.length-60));
      return {at:now,side:dir,mode,price:last.price,vwap,entryDistance:(last.price/vwap-1)*100,
        ratio:sample.ratio,largeRatio:sample.largeRatio,buy:B,sell:S,filteredBuy:LB,filteredSell:LS,
        ratio1mAgo:lag1?.ratio??null,ratio3mAgo:lag3?.ratio??null,ratio5mAgo:lag5?.ratio??null,
        aboveAllSeconds:above.all,aboveLargeSeconds:above.large,
        incomingBuy1m:minute.reduce((x,y)=>x+y.incomingBuy,0),incomingSell1m:minute.reduce((x,y)=>x+y.incomingSell,0),
        outgoingBuy1m:minute.reduce((x,y)=>x+y.outgoingBuy,0),outgoingSell1m:minute.reduce((x,y)=>x+y.outgoingSell,0),
        tech,macro:macroState,action:action||"NO-GO",bothAtEntry:a===dir&&l===dir,
        path:evaluatePath(tape,{at:now,side:dir,price:last.price},right)};
    }
    if(inSession&&complete){
      if(a&&a!==previous.all)crossings.push(entry("all",a));
      if(l&&l!==previous.large)crossings.push(entry("large",l));
      if(action&&action!==previous.action&&now>=activeUntil){
        const t=entry("qualified_replay",action);qualified.push(t);activeUntil=t.path.exitAt;
      }
      if((now-bounds.open)%WINDOW===0&&last&&Number.isFinite(vwap)&&B>0&&S>0)baseline.push(entry("baseline",B>=S?"BUY":"SELL"));
    }
    previous={all:a,large:l,action};
  }
  function checkpoints(e){
    const sign=e.side==="BUY"?1:-1;
    e.checkpoints={};
    for(const m of [5,15,30]){
      const t=get(e.at+m*MIN,0);
      e.checkpoints[m]=t?.complete?{pricePct:sign*(t.price/e.price-1)*100,vwapPct:sign*(t.vwap/e.vwap-1)*100}:null;
    }
    const ahead=samples.slice((e.at-bounds.start)/1000+1,(e.at-bounds.start)/1000+301);
    e.next5mAboveAllSeconds=ahead.filter(x=>x.all===e.side).length;
    e.next5mAboveLargeSeconds=ahead.filter(x=>x.large===e.side).length;
  }
  [...crossings,...qualified,...baseline].forEach(checkpoints);
  const episodes=[];
  for(const e of crossings){
    const existing=episodes.findLast(g=>g.side===e.side&&e.at<g.at+WINDOW);
    if(existing){existing.crossings++;existing.modes=[...new Set([...existing.modes,e.mode])]}
    else episodes.push({...e,crossings:1,modes:[e.mode]});
  }
  const summarize=rows=>({count:rows.length,tp:rows.filter(x=>x.path.status==="tp").length,
    sl:rows.filter(x=>x.path.status==="sl").length,timeout:rows.filter(x=>x.path.status==="timeout").length,
    averageNet:rows.length?rows.reduce((a,x)=>a+x.path.net,0)/rows.length:null});
  return {config:CONFIG,episodes,crossings,qualified,baseline,
    summary:{episodes:summarize(episodes),qualifiedReplay:summarize(qualified),baseline:summarize(baseline),
      sessionSeconds:samples.filter(x=>x.at>=bounds.open&&x.at<bounds.close).length,
      freshSessionSeconds:samples.filter(x=>x.at>=bounds.open&&x.at<bounds.close&&x.complete).length,
      technicalReadySeconds:samples.filter(x=>x.at>=bounds.open&&x.at<bounds.close&&x.technicalReady).length,
      macroReadySeconds:samples.filter(x=>x.at>=bounds.open&&x.at<bounds.close&&x.macroReady).length,
      allInputsReadySeconds:samples.filter(x=>x.at>=bounds.open&&x.at<bounds.close&&x.complete&&x.technicalReady&&x.macroReady).length,
      // Technical snapshots are reconstructed; not actual browser or futures fills.
      classification:"historical replay, not recorded production decisions"}};
}
module.exports={session,localDate,normalize,coverage,ratio,macroStatus,votes,evaluatePath,replay,CONFIG,WINDOW,HORIZON};
