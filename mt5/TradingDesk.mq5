//+------------------------------------------------------------------+
//| TradingDesk.mq5 - the Trading Desk's chart analysis on any chart |
//| Draws what scripts/alerts.js writes to                           |
//| Common\Files\TradingDesk\<symbol>.csv every 5 minutes: supply and |
//| demand zones, fair value gaps, BOS/CHoCH, swings, liquidity       |
//| sweeps and the desk's current setups (entry, stop, target), plus |
//| every trade the desk took on this market. It only draws.         |
//+------------------------------------------------------------------+
#property copyright   "Trading Desk"
#property version     "1.01"
#property description "The Trading Desk's chart analysis and its trades on this market. Draws only; never trades."
#property indicator_chart_window
#property indicator_plots 0

input int  RefreshSeconds = 10;    // how often to read the desk's file again
input int  TradeDays      = 14;    // how many days of the desk's trades to mark
#define MAGIC 20261123             // the desk's 5-minute alert orders (scripts/mt5_bridge.py)
#define TREND_MAGIC 20261124       // the 1-hour trend follower's forward test
#define RSI2_MAGIC 20261127        // the RSI(2) forward test on index CFDs
const string P = "TD_";
datetime lastFile = 0;
int      lastDeals = -1;
datetime lastBar = 0;              // the newest candle the desk's file has seen
bool     old = false;

int OnInit()  { EventSetTimer(MathMax(2, RefreshSeconds)); Refresh(true); return INIT_SUCCEEDED; }
void OnDeinit(const int reason) { EventKillTimer(); ObjectsDeleteAll(0, P); Comment(""); }
void OnTimer() { Refresh(false); }
int OnCalculate(const int rates_total, const int prev_calculated, const int begin, const double &price[]) { return rates_total; }

void Text(const string name, const datetime t, const double p, const string text, const color c, const ENUM_ANCHOR_POINT a)
{
   ObjectCreate(0, name, OBJ_TEXT, 0, t, p);
   ObjectSetString(0, name, OBJPROP_TEXT, text);
   ObjectSetInteger(0, name, OBJPROP_COLOR, c);
   ObjectSetInteger(0, name, OBJPROP_FONTSIZE, 8);
   ObjectSetInteger(0, name, OBJPROP_ANCHOR, a);
   ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
}
void Box(const string name, const datetime t1, const datetime t2, const double lo, const double hi, const color c, const string text)
{
   ObjectCreate(0, name, OBJ_RECTANGLE, 0, t1, hi, t2, lo);
   ObjectSetInteger(0, name, OBJPROP_COLOR, c);
   ObjectSetInteger(0, name, OBJPROP_FILL, true);
   ObjectSetInteger(0, name, OBJPROP_BACK, true);
   ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
   if(text != "") Text(name + "t", t1, hi, text, c, ANCHOR_LEFT_LOWER);
}
void Line(const string name, const datetime t1, const datetime t2, const double p1, const double p2, const color c, const ENUM_LINE_STYLE s, const string text)
{
   ObjectCreate(0, name, OBJ_TREND, 0, t1, p1, t2, p2);
   ObjectSetInteger(0, name, OBJPROP_COLOR, c);
   ObjectSetInteger(0, name, OBJPROP_STYLE, s);
   ObjectSetInteger(0, name, OBJPROP_RAY_RIGHT, false);
   ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
   if(text != "") Text(name + "t", t2, p2, text, c, ANCHOR_RIGHT_LOWER);
}

// The desk's file is behind this chart's candles by over 15 minutes: the desk stopped writing it.
bool Old() { const datetime t = iTime(_Symbol, PERIOD_M5, 0); return lastBar > 0 && t > 0 && t - lastBar > 900; }

// Reads the next field of the CSV row as a number or a time.
double   Num(const int h) { return StringToDouble(FileReadString(h)); }
datetime Tim(const int h) { return (datetime)StringToInteger(FileReadString(h)); }

void Refresh(const bool force)
{
   const string f = "TradingDesk\\" + _Symbol + ".csv";
   HistorySelect(TimeCurrent() - TradeDays * 86400, TimeCurrent() + 86400);
   const int deals = HistoryDealsTotal();
   const datetime mod = FileIsExist(f, FILE_COMMON) ? (datetime)FileGetInteger(f, FILE_MODIFY_DATE, true) : 0;
   if(!force && mod == lastFile && deals == lastDeals && old == Old()) return;
   lastFile = mod; lastDeals = deals;
   ObjectsDeleteAll(0, P);
   string info = "";
   if(mod == 0)
      info = "Trading Desk: no analysis for " + _Symbol + ". It is written every 5 minutes for the desk's 18 watched markets.\n";
   else
   {
      const int h = FileOpen(f, FILE_READ | FILE_CSV | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE, ',');
      int n = 0;
      while(h != INVALID_HANDLE && !FileIsEnding(h))
      {
         const string k = FileReadString(h);
         const string id = P + IntegerToString(n++);
         if(k == "Z")
         {
            const datetime t1 = Tim(h), t2 = Tim(h);
            const double lo = Num(h), hi = Num(h);
            const string kind = FileReadString(h), label = FileReadString(h);
            Box(id, t1, t2, lo, hi, kind == "demand" ? clrSeaGreen : kind == "supply" ? clrIndianRed : clrMediumPurple, label);
         }
         else if(k == "B")
         {
            const datetime t1 = Tim(h), t2 = Tim(h);
            const double p = Num(h), dir = Num(h);
            const string kind = FileReadString(h);
            Line(id, t1, t2, p, p, dir > 0 ? clrLimeGreen : clrTomato, kind == "CHoCH" ? STYLE_DOT : STYLE_SOLID, kind);
         }
         else if(k == "S")
         {
            const datetime t = Tim(h);
            const double p = Num(h);
            const string type = FileReadString(h), label = FileReadString(h);
            Text(id, t, p, label, (label == "HH" || label == "HL") ? clrLimeGreen : (label == "LH" || label == "LL") ? clrTomato : clrSilver,
                 type == "high" ? ANCHOR_LOWER : ANCHOR_UPPER);
         }
         else if(k == "W")
         {
            const datetime t1 = Tim(h), t2 = Tim(h);
            const double p = Num(h), dir = Num(h);
            Line(id, t1, t2, p, p, clrGold, STYLE_DASH, dir > 0 ? "Sweep up" : "Sweep down");
         }
         else if(k == "T")
         {
            const datetime t = Tim(h);
            const string side = FileReadString(h);
            const double entry = Num(h), stop = Num(h), target = Num(h);
            const string label = FileReadString(h);
            const datetime t2 = t + 12 * PeriodSeconds(PERIOD_M5);
            Box(id + "g", t, t2, MathMin(entry, target), MathMax(entry, target), clrDarkGreen, "");
            Box(id + "r", t, t2, MathMin(entry, stop), MathMax(entry, stop), clrMaroon, "");
            Line(id + "e", t, t2, entry, entry, clrWhite, STYLE_SOLID, "Setup: " + label);
         }
         else if(k == "E") lastBar = Tim(h);
         else if(k == "I")
            info += FileReadString(h) + "\n";
         while(!FileIsLineEnding(h) && !FileIsEnding(h)) FileReadString(h); // the rest of the row
      }
      if(h != INVALID_HANDLE) FileClose(h);
   }
   old = Old();
   if(old) info = "OUT OF DATE: the desk has not read this market since " + TimeToString(lastBar) + ". Start the Trading Desk on this PC.\n" + info;
   // The desk's own trades on this market: an arrow at each entry, the result at each exit. Exits are matched
   // by position, because one you close by hand carries no desk mark.
   int mine = 0;
   double total = 0;
   string desk = ";";
   for(int i = 0; i < deals; i++)
   {
      const ulong d = HistoryDealGetTicket(i);
      if(d > 0 && (HistoryDealGetInteger(d, DEAL_MAGIC) == MAGIC || HistoryDealGetInteger(d, DEAL_MAGIC) == TREND_MAGIC || HistoryDealGetInteger(d, DEAL_MAGIC) == RSI2_MAGIC) && HistoryDealGetInteger(d, DEAL_ENTRY) == DEAL_ENTRY_IN)
         desk += IntegerToString(HistoryDealGetInteger(d, DEAL_POSITION_ID)) + ";";
   }
   for(int i = 0; i < deals; i++)
   {
      const ulong d = HistoryDealGetTicket(i);
      if(d == 0 || HistoryDealGetString(d, DEAL_SYMBOL) != _Symbol || StringFind(desk, ";" + IntegerToString(HistoryDealGetInteger(d, DEAL_POSITION_ID)) + ";") < 0) continue;
      const datetime t = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
      const double p = HistoryDealGetDouble(d, DEAL_PRICE);
      const long entry = HistoryDealGetInteger(d, DEAL_ENTRY), type = HistoryDealGetInteger(d, DEAL_TYPE);
      const string id = P + "deal" + IntegerToString((long)d);
      if(entry == DEAL_ENTRY_IN)
      {
         ObjectCreate(0, id, type == DEAL_TYPE_BUY ? OBJ_ARROW_BUY : OBJ_ARROW_SELL, 0, t, p);
         ObjectSetInteger(0, id, OBJPROP_SELECTABLE, false);
         mine++;
      }
      else
      {
         const double profit = HistoryDealGetDouble(d, DEAL_PROFIT) + HistoryDealGetDouble(d, DEAL_SWAP) + HistoryDealGetDouble(d, DEAL_COMMISSION);
         total += profit;
         Text(id, t, p, StringFormat("desk %+.2f", profit), profit >= 0 ? clrLimeGreen : clrTomato, ANCHOR_LEFT);
      }
   }
   info += StringFormat("Desk trades here in the last %d days: %d, closed result %+.2f %s", TradeDays, mine, total, AccountInfoString(ACCOUNT_CURRENCY));
   Comment(info);
   ChartRedraw();
}
