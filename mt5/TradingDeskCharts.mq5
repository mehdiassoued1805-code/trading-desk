//+------------------------------------------------------------------+
//| TradingDeskCharts.mq5 - opens the charts of the desk's trades    |
//| Attach it once to any chart. Each time the Trading Desk opens a  |
//| trade (scripts/mt5_bridge.py, magic 20261123), it opens that     |
//| market's 5-minute chart with the TradingDesk indicator and the   |
//| trade's levels. With AllWatched it also opens the desk's watched |
//| markets once. It never places, changes or closes a trade.        |
//+------------------------------------------------------------------+
#property copyright   "Trading Desk"
#property version     "1.01"
#property description "Opens a 5-minute chart with the TradingDesk indicator for each new desk trade. Never trades."

input bool AllWatched = false;     // also open every market the desk watches (Common\Files\TradingDesk\watch.txt)
#define MAGIC 20261123
#define TREND_MAGIC 20261124           // the 1-hour trend follower's forward test
#define RSI2_MAGIC 20261127            // the RSI(2) forward test
string seen = ";";                 // trades already given a chart, so a chart you close stays closed

int OnInit()
{
   if(AllWatched)
   {
      const int h = FileOpen("TradingDesk\\watch.txt", FILE_READ | FILE_TXT | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE);
      while(h != INVALID_HANDLE && !FileIsEnding(h))
      {
         const string sym = FileReadString(h);
         if(sym != "") Open(sym);
      }
      if(h != INVALID_HANDLE) FileClose(h);
   }
   Check();
   EventSetTimer(10);
   return INIT_SUCCEEDED;
}
void OnDeinit(const int reason) { EventKillTimer(); }
void OnTimer() { Check(); }
void OnTick() {}

// Adds the indicator to a chart that does not have it.
void Add(const long id, const string sym)
{
   for(int i = ChartIndicatorsTotal(id, 0) - 1; i >= 0; i--) if(ChartIndicatorName(id, 0, i) == "TradingDesk") return;
   const int ind = iCustom(sym, PERIOD_M5, "TradingDesk");
   if(ind != INVALID_HANDLE) ChartIndicatorAdd(id, 0, ind);
}
// Opens sym's M5 chart with the indicator, or adds the indicator to the one already open.
void Open(const string sym)
{
   for(long c = ChartFirst(); c >= 0; c = ChartNext(c))
      if(ChartSymbol(c) == sym && ChartPeriod(c) == PERIOD_M5) { Add(c, sym); return; }
   if(!SymbolSelect(sym, true)) return;
   const long id = ChartOpen(sym, PERIOD_M5);
   if(id == 0) return;
   ChartSetInteger(id, CHART_SHOW_TRADE_LEVELS, true);
   Add(id, sym);
}

void Check()
{
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      const ulong t = PositionGetTicket(i);
      if(t == 0 || (PositionGetInteger(POSITION_MAGIC) != MAGIC && PositionGetInteger(POSITION_MAGIC) != TREND_MAGIC && PositionGetInteger(POSITION_MAGIC) != RSI2_MAGIC)) continue;
      const string key = IntegerToString((long)t) + ";";
      if(StringFind(seen, ";" + key) >= 0) continue;
      seen += key;
      Open(PositionGetString(POSITION_SYMBOL));
   }
}
