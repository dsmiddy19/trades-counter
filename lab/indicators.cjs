"use strict";
// Copied verbatim from Trades Counter build 2026.11.25.1; numerical indicator formulas.
  function emaSeries(values, period){
    const out = new Array(values.length).fill(NaN);
    if (values.length < period) return out;

    let seed = 0;
    for (let i=0;i<period;i++) seed += values[i];
    out[period-1] = seed / period;
    const k = 2 / (period + 1);

    for (let i=period;i<values.length;i++) {
      out[i] = values[i] * k + out[i-1] * (1-k);
    }
    return out;
  }

  function calculateMacd(closes){
    if (!Array.isArray(closes) || closes.length < 36) return {macd:NaN,signal:NaN,histogram:NaN,prevHistogram:NaN};
    const e12 = emaSeries(closes,12);
    const e26 = emaSeries(closes,26);
    const macdVals = [];
    for (let i=0;i<closes.length;i++) {
      if (Number.isFinite(e12[i]) && Number.isFinite(e26[i])) macdVals.push(e12[i]-e26[i]);
    }
    const sigVals = emaSeries(macdVals,9);
    if (!macdVals.length || !Number.isFinite(sigVals[sigVals.length-1])) return {macd:NaN,signal:NaN,histogram:NaN,prevHistogram:NaN};
    const macd = macdVals[macdVals.length-1];
    const signal = sigVals[sigVals.length-1];
    const histogram = macd - signal;
    let prevHistogram = NaN;
    if (macdVals.length >= 2 && Number.isFinite(sigVals[sigVals.length-2])) {
      prevHistogram = macdVals[macdVals.length-2] - sigVals[sigVals.length-2];
    }
    return {macd,signal,histogram,prevHistogram};
  }

  function calculateRsi(closes, period=14){
    if (!Array.isArray(closes) || closes.length < period + 1) return NaN;
    let gains=0, losses=0;
    for (let i=1;i<=period;i++) {
      const d=closes[i]-closes[i-1];
      if (d>=0) gains += d; else losses -= d;
    }
    let avgGain=gains/period;
    let avgLoss=losses/period;
    for (let i=period+1;i<closes.length;i++) {
      const d=closes[i]-closes[i-1];
      const gain=d>0?d:0;
      const loss=d<0?-d:0;
      avgGain=((avgGain*(period-1))+gain)/period;
      avgLoss=((avgLoss*(period-1))+loss)/period;
    }
    if (avgLoss===0) return 100;
    const rs=avgGain/avgLoss;
    return 100-(100/(1+rs));
  }

  function calculateCmf(bars, period=20){
    if (!Array.isArray(bars) || bars.length < period) return NaN;
    const recent=bars.slice(-period);
    let mfv=0, volume=0;
    for (const b of recent) {
      const range=b.high-b.low;
      const mfm=range===0?0:(((b.close-b.low)-(b.high-b.close))/range);
      const v=Number.isFinite(b.volume)?b.volume:0;
      mfv += mfm*v;
      volume += v;
    }
    return volume>0?mfv/volume:NaN;
  }
module.exports={emaSeries,calculateMacd,calculateRsi,calculateCmf};
