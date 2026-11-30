"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {session,coverage,ratio,macroStatus,evaluatePath,replay,WINDOW}=require("./replay.cjs");
const {collectTrades}=require("./collect.cjs");
const B=session("2026-11-30");
const row=(id,ts,price=2000,size=1,side="sell")=>({trade_id:id,time:new Date(ts).toISOString(),price:String(price),size:String(size),side});
const base=[row(10,B.start-1000),row(11,B.start+1000),row(12,B.end+1000)];
test("Eastern session handles standard and daylight time; excludes weekends",()=>{
 assert.equal(new Date(B.start).toISOString(),"2026-11-30T14:00:00.000Z");
 assert.equal(new Date(session("2026-07-06").start).toISOString(),"2026-07-06T13:00:00.000Z");
 assert.equal(B.end-B.start,450*60000);
 assert.throws(()=>session("2026-11-28"));
});
test("both witnesses, contiguous IDs, deduplication, maker-side reversal",()=>{
 const x=coverage([base[2],base[0],base[1],base[1]],B);
 assert.equal(x.ok,true);assert.equal(x.duplicates,1);assert.equal(x.count,3);
 assert.equal(x.tape[1].buy,true);
 assert.equal(coverage([base[0],base[2]],B).missing,1);
 assert.equal(coverage(base.slice(1),B).ok,false);
 assert.equal(coverage(base.slice(0,2),B).ok,false);
 assert.equal(coverage([...base,row(11,B.start+1000,2001)],B).ok,false);
 assert.equal(coverage([...base,{trade_id:"invalid"}],B).ok,false);
 assert.equal(coverage([row(10,B.start-1),row(11,B.end-1),row(12,B.start+1),row(13,B.end+1)],B).ok,false);
});
test("ratio is signed relative base volume",()=>{
 assert.equal(ratio(1200,600),2);assert.equal(ratio(600,1200),-2);
});
test("calendar snapshots cannot leak future publication; high impact window blocks",()=>{
 const now=B.open+3600000;
 const events=[{date:new Date(now+1800000).toISOString(),country:"USD",impact:"High",title:"Fixture"}];
 assert.equal(macroStatus(now,[{at:now+1,events}]),"UNKNOWN");
 assert.equal(macroStatus(now,[{at:now-1,events}]),"BLOCK");
 assert.equal(macroStatus(now+2*3600000,[{at:now-1,events}]),"CLEAR");
});
test("ordered execution path selects first hit, not a later target",()=>{
 const at=B.open;
 const ticks=[{ts:at+1,price:1969},{ts:at+2,price:2020}];
 const x=evaluatePath(ticks,{at,side:"BUY",price:2000},0);
 assert.equal(x.status,"sl");assert.equal(x.exit,1969);assert.ok(x.net<x.gross);
 const y=evaluatePath(ticks,{at,side:"SELL",price:2000},0);
 assert.equal(y.status,"tp");
});
test("paginated collector rejects a stuck cursor and keeps evidence",async()=>{
 const pages=[[row(12,B.end+1000),row(11,B.start+1000)],[row(10,B.start-1000)]];
 let n=0;
 const x=await collectTrades(B,async()=>({json:pages[n++],headers:new Headers({"cb-after":String(12-n)})}),5,0);
 assert.equal(x.pages,2);assert.equal(coverage(x.rows,B).ok,true);
 const y=await collectTrades(B,async()=>({json:pages[0],headers:new Headers({"cb-after":"11"})}),5,0);
 assert.match(y.stop,/cursor/);
});
test("missing historical calendar prevents qualifying any trades; replay uses only past data at entry",()=>{
 const rows=[row(1,B.start-1000)];
 let id=2;
 // Continuous synthetic execution tape, with an abrupt buy-side increase after open.
 for(let t=B.start;t<=B.end;t+=10000){
   const aggressive=t>=B.open+60000&&t<B.open+600000;
   rows.push(row(id++,t,2000,aggressive?100:20,aggressive||id%2===0?"sell":"buy"));
 }
 rows.push(row(id,B.end+1000));
 const verified=coverage(rows,B);assert.equal(verified.ok,true);
 const result=replay(verified.tape,B,[],[]);
 assert.equal(result.qualified.length,0);
 assert.equal(result.summary.freshSessionSeconds,result.summary.sessionSeconds);
 assert.ok(result.crossings.length>0);
 const first=result.crossings[0];
 const past=verified.tape.filter(t=>t.ts>=first.at-WINDOW&&t.ts<=first.at);
 const buy=past.filter(t=>t.buy).reduce((a,t)=>a+t.qty,0);
 const sell=past.filter(t=>!t.buy).reduce((a,t)=>a+t.qty,0);
 assert.equal(first.buy,buy);assert.equal(first.sell,sell);
 assert.ok(Math.abs(first.ratio-ratio(buy,sell))<1e-9);
 assert.equal(first.macro,"UNKNOWN");
 assert.ok(result.baseline.length>0);
});
