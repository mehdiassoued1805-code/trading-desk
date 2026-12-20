//+------------------------------------------------------------------+
//| VwapBands.mq5 - emir's session VWAP for scalping (YouTube         |
//| gdss7i-kjDM, the user, Nov 30) with the previous session's volume |
//| profile: VWAP, the 1 SD value area filled, 1.5 and 2 SD bands,    |
//| and yesterday's point of control and 70% value area. Tick volume, |
//| New York session times. The VwapScalper robot reads these lines.  |
//+------------------------------------------------------------------+
#property copyright   "Trading Desk"
#property version     "1.00"
#property description "Session VWAP with 1, 1.5 and 2 SD bands and the previous session's volume profile (POC, value area). Draws only."
#property indicator_chart_window
#property indicator_buffers 14
#property indicator_plots   9
#property indicator_type1   DRAW_FILLING
#property indicator_color1  C'24,44,72',C'24,44,72'
#property indicator_label1  "+1 SD;-1 SD"
#property indicator_type2   DRAW_LINE
#property indicator_color2  clrGold
#property indicator_width2  2
#property indicator_label2  "VWAP"
#property indicator_type3   DRAW_LINE
#property indicator_color3  clrTomato
#property indicator_label3  "+2 SD"
#property indicator_type4   DRAW_LINE
#property indicator_color4  clrLimeGreen
#property indicator_label4  "-2 SD"
#property indicator_type5   DRAW_LINE
#property indicator_color5  C'120,80,80'
#property indicator_style5  STYLE_DOT
#property indicator_label5  "+1.5 SD"
#property indicator_type6   DRAW_LINE
#property indicator_color6  C'80,120,80'
#property indicator_style6  STYLE_DOT
#property indicator_label6  "-1.5 SD"
#property indicator_type7   DRAW_LINE
#property indicator_color7  clrMediumPurple
#property indicator_style7  STYLE_DASH
#property indicator_label7  "Previous POC"
#property indicator_type8   DRAW_LINE
#property indicator_color8  clrSlateBlue
#property indicator_style8  STYLE_DOT
#property indicator_label8  "Previous VAH"
#property indicator_type9   DRAW_LINE
#property indicator_color9  clrSlateBlue
#property indicator_style9  STYLE_DOT
#property indicator_label9  "Previous VAL"

input string SessionStart = "09:30"; // New York time the VWAP starts (09:30 stocks; 18:00 for the futures night session)
input string SessionEnd   = "16:00"; // New York time it ends
input bool   ShowHalf     = true;    // the 1.5 SD bands (his low-energy days)
input bool   ShowProfile  = true;    // the previous session's POC and value area
input int    MaxBars      = 20000;   // bars computed

double Up1[], Dn1[], Vw[], Up2[], Dn2[], Up15[], Dn15[], Poc[], Vah[], Val[], PV[], PV2[], VV[], SS[];
int    start = 0, len = 0, off = 0;

int Minutes(const string s) { string p[]; return StringSplit(s, ':', p) == 2 ? (int)StringToInteger(p[0]) * 60 + (int)StringToInteger(p[1]) : -1; }
// US daylight time: second Sunday of March 2:00 to the first Sunday of November 2:00, New York.
bool UsDst(const datetime utc)
{
   MqlDateTime d; TimeToStruct(utc, d);
   if(d.mon < 3 || d.mon > 11) return false;
   if(d.mon > 3 && d.mon < 11) return true;
   MqlDateTime f = d; f.day = 1; f.hour = 0; f.min = 0; f.sec = 0;
   const datetime first = StructToTime(f); MqlDateTime fd; TimeToStruct(first, fd);
   const int sun = 1 + (7 - fd.day_of_week) % 7; // the first Sunday's date
   return d.mon == 3 ? utc >= first + (sun + 6) * 86400 + 7 * 3600 : utc < first + (sun - 1) * 86400 + 6 * 3600;
}
datetime Ny(const datetime server) { const datetime utc = server - off; return utc + (UsDst(utc) ? -4 : -5) * 3600; }
// Minutes since the session started, or -1 outside it; and the session's number (the New York day it ends on).
int  Into(const datetime t) { MqlDateTime d; TimeToStruct(Ny(t), d); const int m = (d.hour * 60 + d.min - start + 1440) % 1440; return m < len ? m : -1; }
long Session(const datetime t) { return (long)(Ny(t) + (1440 - start) * 60) / 86400; }

int OnInit()
{
   start = Minutes(SessionStart); const int end = Minutes(SessionEnd);
   if(start < 0 || end < 0 || start == end) { Print("VwapBands: SessionStart/SessionEnd must be like 09:30"); return INIT_PARAMETERS_INCORRECT; }
   len = (end - start + 1440) % 1440;
   off = (int)MathRound((double)(TimeTradeServer() - TimeGMT()) / 1800.0) * 1800;
   if(MathAbs(off) > 14 * 3600) off = 2 * 3600; // not connected yet: TenTrade's UTC+2
   SetIndexBuffer(0, Up1); SetIndexBuffer(1, Dn1); SetIndexBuffer(2, Vw); SetIndexBuffer(3, Up2); SetIndexBuffer(4, Dn2);
   SetIndexBuffer(5, Up15); SetIndexBuffer(6, Dn15); SetIndexBuffer(7, Poc); SetIndexBuffer(8, Vah); SetIndexBuffer(9, Val);
   SetIndexBuffer(10, PV, INDICATOR_CALCULATIONS); SetIndexBuffer(11, PV2, INDICATOR_CALCULATIONS); SetIndexBuffer(12, VV, INDICATOR_CALCULATIONS); SetIndexBuffer(13, SS, INDICATOR_CALCULATIONS);
   for(int p = 0; p < 9; p++) PlotIndexSetDouble(p, PLOT_EMPTY_VALUE, EMPTY_VALUE);
   if(!ShowHalf) { PlotIndexSetInteger(4, PLOT_DRAW_TYPE, DRAW_NONE); PlotIndexSetInteger(5, PLOT_DRAW_TYPE, DRAW_NONE); }
   if(!ShowProfile) for(int p = 6; p < 9; p++) PlotIndexSetInteger(p, PLOT_DRAW_TYPE, DRAW_NONE);
   ChartSetInteger(0, CHART_FOREGROUND, true); // the candles over the filled value area
   IndicatorSetString(INDICATOR_SHORTNAME, "VWAP " + SessionStart + "-" + SessionEnd + " NY");
   return INIT_SUCCEEDED;
}

void Empty(const int i) { Up1[i] = Dn1[i] = Vw[i] = Up2[i] = Dn2[i] = Up15[i] = Dn15[i] = Poc[i] = Vah[i] = Val[i] = EMPTY_VALUE; PV[i] = PV2[i] = VV[i] = 0; SS[i] = -1; }
// The previous session's profile, bars a..z: tick volume spread evenly over each range, 100 bins, value area 70%.
void Profile(const int a, const int z, const double &high[], const double &low[], const long &vol[], double &poc, double &vah, double &val)
{
   double lo = low[a], hi = high[a];
   for(int i = a; i <= z; i++) { lo = MathMin(lo, low[i]); hi = MathMax(hi, high[i]); }
   const int n = 100; const double w = hi > lo ? (hi - lo) / n : _Point; double v[100]; ArrayInitialize(v, 0);
   for(int i = a; i <= z; i++)
   {
      const int p = MathMin(n - 1, (int)((low[i] - lo) / w)), q = MathMin(n - 1, (int)((high[i] - lo) / w));
      const double each = MathMax(1.0, (double)vol[i]) / (q - p + 1);
      for(int k = p; k <= q; k++) v[k] += each;
   }
   int c = 0; double total = 0;
   for(int k = 0; k < n; k++) { total += v[k]; if(v[k] > v[c]) c = k; }
   int b = c, t = c; double inside = v[c];
   while(inside < 0.7 * total && (b > 0 || t < n - 1))
   {
      const double down = b > 0 ? v[b - 1] : -1, up = t < n - 1 ? v[t + 1] : -1;
      if(up >= down) inside += v[++t]; else inside += v[--b];
   }
   poc = lo + (c + 0.5) * w; val = lo + b * w; vah = lo + (t + 1) * w;
}

int OnCalculate(const int rates_total, const int prev_calculated, const datetime &time[], const double &open[], const double &high[], const double &low[],
                const double &close[], const long &tick_volume[], const long &volume[], const int &spread[])
{
   const int first = MathMax(1, rates_total - MaxBars);
   int from = prev_calculated > 0 ? MathMax(first, prev_calculated - 1) : first;
   if(prev_calculated == 0) for(int i = 0; i < from; i++) Empty(i);
   for(int i = from; i < rates_total; i++)
   {
      if(Into(time[i]) < 0) { Empty(i); continue; }
      const bool same = SS[i - 1] >= 0 && Session(time[i - 1]) == Session(time[i]);
      const double tp = (high[i] + low[i] + close[i]) / 3, v = MathMax(1.0, (double)tick_volume[i]);
      PV[i] = (same ? PV[i - 1] : 0) + tp * v; PV2[i] = (same ? PV2[i - 1] : 0) + tp * tp * v; VV[i] = (same ? VV[i - 1] : 0) + v;
      SS[i] = same ? SS[i - 1] : i;
      const double vw = PV[i] / VV[i], sd = MathSqrt(MathMax(0, PV2[i] / VV[i] - vw * vw));
      Vw[i] = vw; Up1[i] = vw + sd; Dn1[i] = vw - sd; Up2[i] = vw + 2 * sd; Dn2[i] = vw - 2 * sd; Up15[i] = vw + 1.5 * sd; Dn15[i] = vw - 1.5 * sd;
      if(same) { Poc[i] = Poc[i - 1]; Vah[i] = Vah[i - 1]; Val[i] = Val[i - 1]; continue; }
      Poc[i] = Vah[i] = Val[i] = EMPTY_VALUE; // a new session: the last one's profile
      int j = i - 1;
      while(j > first && j > i - 3000 && SS[j] < 0) j--;
      if(j > first && SS[j] >= 0 && (int)SS[j] >= first) { double p, h, l; Profile((int)SS[j], j, high, low, tick_volume, p, h, l); Poc[i] = p; Vah[i] = h; Val[i] = l; }
   }
   return rates_total;
}
