"use strict";
const fs=require("node:fs");
const path=require("node:path");
const zlib=require("node:zlib");
const {session,localDate,coverage,replay,WINDOW}=require("./replay.cjs");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const PRODUCT="ETH-USD",BASE="https://api.exchange.coinbase.com";
const MAX_PAGES=600;
const REPO="dsmiddy19/trades-counter";
async function request(url){
  for(let attempt=0;attempt<4;attempt++){
    try{
      const res=await fetch(url,{headers:{Accept:"application/json","User-Agent":"TradesLab-private-research/1.0","Cache-Control":"no-cache"},signal:AbortSignal.timeout(15000)});
      if(res.ok)return {json:await res.json(),headers:res.headers};
      if(![429,500,502,503,504].includes(res.status))throw Object.assign(Error("HTTP "+res.status),{permanent:true});
      const retry=Number(res.headers.get("retry-after"))||0;
      await sleep(Math.max(retry*1000,1000*2**attempt));
    }catch(e){if(e.permanent||attempt===3)throw e;await sleep(1000*2**attempt)}
  }
  throw Error("Request retry limit reached");
}
async function collectTrades(bounds,load=request,maxPages=MAX_PAGES,pace=250){
  let after=null,pages=0,rows=[],oldest=Infinity,stop="page cap",cursorSeen=new Set();
  for(;pages<maxPages;){
    const query=new URLSearchParams({limit:"1000"});
    if(after!==null)query.set("after",after);
    let result;
    try{result=await load(BASE+"/products/"+PRODUCT+"/trades?"+query)}
    catch(e){stop="request failed: "+e.message;break}
    const batch=result.json;
    pages++;
    if(!Array.isArray(batch)||!batch.length){stop="empty trade page";break}
    rows.push(...batch);
    for(const t of batch){const ts=Date.parse(t.time);if(Number.isFinite(ts))oldest=Math.min(oldest,ts)}
    if(oldest<bounds.start){stop="start witness reached";break}
    const next=result.headers.get("cb-after")||String(batch.at(-1).trade_id||"");
    if(!/^\d+$/.test(next)||cursorSeen.has(next)||(after!==null&&Number(next)>=Number(after))){stop="cursor failed to advance";break}
    cursorSeen.add(next);after=next;
    if(pace)await sleep(pace);
  }
  return {rows,pages,stop};
}
async function history(bounds){
  const u=new URL(BASE+"/products/"+PRODUCT+"/candles");
  u.search=new URLSearchParams({granularity:"900",start:new Date(bounds.start-121*WINDOW).toISOString(),end:new Date(bounds.start).toISOString()});
  const {json}=await request(u);
  if(!Array.isArray(json))throw Error("Invalid candle response");
  return json.map(r=>({ts:Number(r[0])*1000,low:Number(r[1]),high:Number(r[2]),open:Number(r[3]),close:Number(r[4]),volume:Number(r[5])}))
    .filter(b=>b.ts<bounds.start&&[b.ts,b.low,b.high,b.open,b.close,b.volume].every(Number.isFinite)&&b.low>0&&b.high>=b.low&&b.volume>=0)
    .sort((a,b)=>a.ts-b.ts);
}
async function calendarHistory(bounds){
  const base="https://api.github.com/repos/"+REPO+"/commits?path=calendar.json";
  const before=await request(base+"&per_page=1&until="+encodeURIComponent(new Date(bounds.start).toISOString()));
  const during=await request(base+"&per_page=100&since="+encodeURIComponent(new Date(bounds.start).toISOString())+"&until="+encodeURIComponent(new Date(bounds.close).toISOString()));
  const commits=[...(before.json||[]),...(during.json||[])];
  const result=[];
  for(const c of new Map(commits.map(c=>[c.sha,c])).values()){
    const at=Date.parse(c.commit.committer.date);
    if(!Number.isFinite(at)||!(/^[a-f0-9]{40}$/).test(c.sha))continue;
    const {json}=await request("https://raw.githubusercontent.com/"+REPO+"/"+c.sha+"/calendar.json");
    if(Array.isArray(json))result.push({at,sha:c.sha,events:json});
  }
  return result.sort((a,b)=>a.at-b.at);
}
function write(out,name,data){fs.writeFileSync(path.join(out,name),JSON.stringify(data,null,2)+"\n")}
async function main(){
  // Enforced a second time here, independent of workflow job condition.
  if(process.env.LAB_PRIVATE_REPO!=="true")throw Error("Live research is disabled outside a private repository");
  const date=process.argv[2]||localDate(Date.now());
  const bounds=session(date);
  if(Date.now()<=bounds.end+60000)throw Error("Full session plus outcome window not yet complete");
  if(Date.now()-bounds.end>24*60*60000)throw Error("Date outside bounded 24-hour recovery horizon");
  const out=path.resolve("lab-output");fs.mkdirSync(out,{recursive:true});
  const batch=await collectTrades(bounds);
  const verified=coverage(batch.rows,bounds);
  const {tape,...quality}=verified;
  const report={date,product:PRODUCT,source:"Coinbase Exchange spot",build:"2026.11.25.1",coverage:{...quality,pages:batch.pages,stop:batch.stop},bounds,createdAt:new Date().toISOString()};
  write(out,"coverage.json",report);
  // Raw evidence is private; compressed archive retained by Actions.
  fs.writeFileSync(path.join(out,"executions.json.gz"),zlib.gzipSync(JSON.stringify(verified.ok?tape:batch.rows)));
  if(!quality.ok){console.error("Session coverage failed. No strategy outcomes generated.");process.exitCode=2;return}
  const [h,c]=await Promise.allSettled([history(bounds),calendarHistory(bounds)]);
  const bars=h.status==="fulfilled"?h.value:[],macro=c.status==="fulfilled"?c.value:[];
  write(out,"inputs.json",{bars,macro,technicalHistory:h.status,calendarHistory:c.status});
  const result=replay(tape,bounds,bars,macro);
  report.inputQuality={completedCandles:bars.length,calendarSnapshots:macro.length,
    technicalHistory:h.status,calendarHistory:c.status,
    qualificationAvailable:bars.length>=36&&macro.length>0};
  write(out,"coverage.json",report);
  write(out,"research.json",{...report,...result});
  const line=(name,x)=>"| "+name+" | "+x.count+" | "+x.tp+" | "+x.sl+" | "+x.timeout+" | "+(x.averageNet===null?"—":x.averageNet.toFixed(4)+"%")+" |";
  fs.writeFileSync(path.join(out,"report.md"),[
    "# Trades Lab · "+date,"","Coinbase ETH-USD · rolling 15m · production formula snapshot 2026.11.25.1",
    "","Verified execution coverage: "+quality.count+" executions, zero missing IDs, both boundary witnesses.",
    "Fresh decision seconds: "+result.summary.freshSessionSeconds+"/"+result.summary.sessionSeconds,
    "Technical seed candles: "+bars.length+"; historical calendar snapshots: "+macro.length,
    "","| Study | Entries | TP first | SL first | Timeout | Mean estimated net |","|---|---:|---:|---:|---:|---:|",
    line("Raw aggression episodes",result.summary.episodes),line("Qualified reconstructed signals",result.summary.qualifiedReplay),line("15m time-grid baseline",result.summary.baseline),
    "","Replayed signals are estimates, not the actual dashboard decisions: technical updates are aligned to a fixed 30-second grid, macro snapshots use publication time, and no manual overrides are assumed. Missing inputs block simulated qualification. Spot returns are unleveraged, use illustrative costs, and do not model futures funding, liquidation, fill liquidity or actual trades. Baseline intervals and episodes may overlap. Do not infer a trading edge from a short sample."
  ].join("\n")+"\n");
  console.log("Private research replay completed; report and coverage archived.");
}
if(require.main===module)main().catch(e=>{console.error("Research run failed:",e.message);process.exitCode=1});
module.exports={collectTrades,history,calendarHistory};
