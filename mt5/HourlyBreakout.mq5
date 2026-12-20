//+------------------------------------------------------------------+
//| HourlyBreakout.mq5 - GoldTrend's hourly breakout for ANY chart of |
//| the main demo (the user, Dec 2: "use it in the normal MetaTrader, |
//| not only on gold"). An hour that closes above the last 100 hours  |
//| is bought, one that closes below them is sold; out when an hour   |
//| closes 2 ATR back from the best close. One trade per chart, sized |
//| so those 2 ATR are RiskPct of the balance, with an emergency stop |
//| twice as far at the broker for when this PC is off. Same rules as |
//| slow() in scripts/experiment-cost.js; replayed on every market in |
//| scripts/experiment-5y.js (exp-aj). A forward test, not to earn.   |
//+------------------------------------------------------------------+
#property copyright   "Trading Desk"
#property version     "1.00"
#property description "Hourly 100-bar breakout on any chart, one trade per chart. Demo accounts only: it refuses a real one."
#include <Trade/Trade.mqh>

input long   OnlyAccount = 0; // Your DEMO account number
input double RiskPct     = 1;      // Loss at 2 ATR, in % of the balance (at most 2)
input double MaxRiskPct  = 3;      // No trade when the smallest lot risks more than this, in %
input int    Bars100     = 100;    // Hours to break out of
input double AtrBack     = 2;      // Leave this many ATR back from the best close
input int    MaxPerDay   = 5;      // New trades a day at most, all its charts together
#define MAGIC 20261129             // not the alerts (23), trend (24), gold (25, 26), RSI(2) (27) or VWAP (28)
#define TF PERIOD_H1
#define ATRLEN 100

CTrade   trade;
datetime done = 0;                 // the hour already decided
string   note = "", said = "";

bool IsDemo() { return AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO; }
bool Mine()   { return PositionGetInteger(POSITION_MAGIC) == MAGIC && PositionGetString(POSITION_SYMBOL) == _Symbol; }

// Why the robot must not trade here, or "" when it may. Asked again before every action.
string Refuse()
{
   if(!IsDemo()) return "This is not a demo account. The robot only runs on demo accounts.";
   if(AccountInfoInteger(ACCOUNT_LOGIN) != OnlyAccount) return StringFormat("This is account %I64d, not the one in OnlyAccount (%I64d).", AccountInfoInteger(ACCOUNT_LOGIN), OnlyAccount);
   if(RiskPct <= 0 || RiskPct > 2 || MaxRiskPct < RiskPct || MaxRiskPct > 5 || Bars100 < 10 || AtrBack <= 0) return "One of the inputs is out of range.";
   return "";
}

int OnInit()
{
   string why = Refuse();
   if(why != "") { Alert("Hourly Breakout: ", why); Comment("Hourly Breakout stopped: ", why); return INIT_FAILED; }
   trade.SetExpertMagicNumber(MAGIC);
   trade.SetTypeFillingBySymbol(_Symbol);
   trade.SetDeviationInPoints(100);
   done = 0; note = said = "";
   Print("Hourly Breakout 1.00 started on ", _Symbol);
   EventSetTimer(1);
   return INIT_SUCCEEDED;
}
void OnDeinit(const int reason) { EventKillTimer(); if(reason != REASON_INITFAILED) Comment(""); }
void OnTimer() { Step(); }

// The ATR after the bar at this shift closed, as in the replay: a running average of the true range.
double Atr(const int shift)
{
   int from = shift + 1000;
   if(iBars(_Symbol, TF) < from + 2) return 0;
   double a = 0;
   for(int i = from; i >= shift; i--)
   {
      double c = iClose(_Symbol, TF, i + 1), tr = MathMax(iHigh(_Symbol, TF, i), c) - MathMin(iLow(_Symbol, TF, i), c);
      a = i == from ? tr : i > from - ATRLEN ? a + (tr - a) / (from - i + 1) : a + (tr - a) / ATRLEN;
   }
   return a;
}
// 1 when the closed bar at this shift closed above the highs before it, -1 below the lows, 0 neither.
int Signal(const int shift)
{
   if(iBars(_Symbol, TF) < shift + Bars100 + 2) return 0;
   double hi = -DBL_MAX, lo = DBL_MAX, c = iClose(_Symbol, TF, shift);
   for(int i = shift + 1; i <= shift + Bars100; i++) { hi = MathMax(hi, iHigh(_Symbol, TF, i)); lo = MathMin(lo, iLow(_Symbol, TF, i)); }
   return c > hi ? 1 : c < lo ? -1 : 0;
}
// Selects the open trade. False when there is none.
bool Held()
{
   for(int i = PositionsTotal() - 1; i >= 0; i--) if(PositionGetTicket(i) > 0 && Mine()) return true;
   return false;
}
// The selected trade's risk: its emergency stop is twice that far from its price.
double Dist() { return MathAbs(PositionGetDouble(POSITION_PRICE_OPEN) - PositionGetDouble(POSITION_SL)) / 2; }
// The last closed hour is too far back from the best close since the trade opened.
bool ShouldLeave()
{
   if(PositionGetDouble(POSITION_SL) <= 0) return true; // without its stop the risk is not known
   int side = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? 1 : -1, first = iBarShift(_Symbol, TF, (datetime)PositionGetInteger(POSITION_TIME));
   double px = iOpen(_Symbol, TF, first), best = 0;
   if(first < 1) return false; // still in the hour it opened in
   for(int i = first; i >= 1; i--) best = MathMax(best, side * (iClose(_Symbol, TF, i) - px));
   return best - side * (iClose(_Symbol, TF, 1) - px) >= Dist();
}
// Its result on this chart's market, from the account's history, also when a trade was closed by hand.
double Result(int &rounds, int &good)
{
   double sum = 0; rounds = good = 0; ulong mine[];
   if(!HistorySelect(0, TimeCurrent() + 86400)) return 0;
   for(int i = 0; i < HistoryDealsTotal(); i++)
   {
      ulong t = HistoryDealGetTicket(i), id = HistoryDealGetInteger(t, DEAL_POSITION_ID);
      if(HistoryDealGetInteger(t, DEAL_ENTRY) == DEAL_ENTRY_IN && HistoryDealGetInteger(t, DEAL_MAGIC) == MAGIC && HistoryDealGetString(t, DEAL_SYMBOL) == _Symbol) { int n = ArraySize(mine); ArrayResize(mine, n + 1); mine[n] = id; }
      bool ours = false; for(int k = ArraySize(mine) - 1; k >= 0 && !ours; k--) ours = mine[k] == id && id > 0;
      if(!ours) continue;
      double p = HistoryDealGetDouble(t, DEAL_PROFIT) + HistoryDealGetDouble(t, DEAL_SWAP) + HistoryDealGetDouble(t, DEAL_COMMISSION);
      sum += p;
      if(HistoryDealGetInteger(t, DEAL_ENTRY) == DEAL_ENTRY_OUT) { rounds++; if(p > 0) good++; }
   }
   return sum;
}
bool Allowed()
{
   if(TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) && MQLInfoInteger(MQL_TRADE_ALLOWED)) return true;
   note = "Algo Trading is OFF: press the toolbar button (green), and F7 > Common > Allow Algo Trading.";
   return false;
}
// New trades this robot opened today (the broker's day), by its magic and its order comment ("breakout h1").
// The user's cap of Dec 4, 2026: at most MaxPerDay new trades a day.
int TodayEntries(const string tag)
{
   datetime now = TimeCurrent(), day0 = now - now % 86400; int n = 0;
   if(!HistorySelect(day0, now + 86400)) return 0;
   for(int i = 0; i < HistoryDealsTotal(); i++)
   {
      ulong t = HistoryDealGetTicket(i);
      if(HistoryDealGetInteger(t, DEAL_ENTRY) == DEAL_ENTRY_IN && HistoryDealGetInteger(t, DEAL_MAGIC) == MAGIC && StringFind(HistoryDealGetString(t, DEAL_COMMENT), tag) >= 0) n++;
   }
   return n;
}
void Open(const int dir)
{
   if(TodayEntries("breakout h1") >= MaxPerDay) { note = StringFormat("Daily limit: %d trades opened today, none more until tomorrow.", MaxPerDay); return; }
   double money = AccountInfoDouble(ACCOUNT_BALANCE), dist = AtrBack * Atr(1), perLot = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_VALUE) / SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE), step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP), minLot = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   if(dist <= 0 || perLot <= 0 || step <= 0) { note = "No size: the prices are not ready."; return; }
   double lots = MathMin(SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX), MathMax(minLot, MathFloor(money * RiskPct / 100 / (dist * perLot) / step + 1e-9) * step));
   if(lots * dist * perLot > money * MaxRiskPct / 100) { note = StringFormat("Skipped a trade: the smallest lot risks %.2f, more than %.0f%% of %.2f.", lots * dist * perLot, MaxRiskPct, money); return; }
   double px = SymbolInfoDouble(_Symbol, dir > 0 ? SYMBOL_ASK : SYMBOL_BID), sl = NormalizeDouble(px - dir * 2 * dist, _Digits);
   bool ok = dir > 0 ? trade.Buy(NormalizeDouble(lots, 2), _Symbol, 0, sl, 0, "breakout h1") : trade.Sell(NormalizeDouble(lots, 2), _Symbol, 0, sl, 0, "breakout h1");
   note = ok && trade.ResultRetcode() == TRADE_RETCODE_DONE ? "" : "Order refused: " + trade.ResultRetcodeDescription();
}

void Step()
{
   string why = Refuse();
   if(why != "") { Comment("Hourly Breakout stopped: ", why); if(!IsDemo()) ExpertRemove(); return; }
   datetime bar = iTime(_Symbol, TF, 0);
   bool held = Held();
   if(iBars(_Symbol, TF) < 1200 || !SeriesInfoInteger(_Symbol, TF, SERIES_SYNCHRONIZED)) note = "Loading the hourly bars...";
   else if(bar > 0 && bar != done && (TimeCurrent() - bar >= 2)) // once an hour, after the hour closed
   {
      if(held && ShouldLeave()) { if(Allowed()) { if(trade.PositionClose(PositionGetInteger(POSITION_TICKET))) note = ""; else note = "Close refused: " + trade.ResultRetcodeDescription(); } held = Held(); if(held) { Show(); return; } } // a close that failed is tried again
      int dir = !held && TimeCurrent() - bar < 600 ? Signal(1) : 0; // never a late entry
      if(dir != 0) { if(Allowed()) Open(dir); }
      else if(!held && note == "Loading the hourly bars...") note = "";
      done = bar;
   }
   Show();
}
void Show()
{
   int rounds, good; double sum = Result(rounds, good);
   if(note != said) { said = note; if(note != "") Print("Hourly Breakout: ", note); } // once each time it changes
   string trades = "No open trade: waiting for an hour that closes beyond its last " + (string)Bars100 + " hours";
   if(Held()) trades = StringFormat("Open %s %.2f lots, profit %.2f, leaves when an hour closes %s back from its best", PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "BUY" : "SELL", PositionGetDouble(POSITION_VOLUME), PositionGetDouble(POSITION_PROFIT), DoubleToString(Dist(), _Digits));
   Comment(StringFormat("Hourly Breakout 1.00 on %s  (DEMO, account %I64d)\nRisk %.1f%% of the balance a trade\n%s\nTrades %d, won %d, result %.2f\n%s", _Symbol, AccountInfoInteger(ACCOUNT_LOGIN), RiskPct, trades, rounds, good, sum, note));
}
//+------------------------------------------------------------------+
